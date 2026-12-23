/**
 * Shared strict-mode validation for Rich UI Markdown and Mermaid nodes (`SEC-07`, `MCP-18`).
 * Used identically by server (`rich-validator.ts`) and browser (`V1DocumentSurface.tsx`, `MarkdownContent.tsx`)
 * so declarative UI validation, post-eval validation, and browser rendering never diverge.
 */

const NAMED_HTML_ENTITIES: Record<string, string> = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  sol: '/',
  bsol: '\\',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeHtmlCharRefs(raw: string): string {
  return raw.replace(/&(?:#([0-9]{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (m, dec?: string, hex?: string, named?: string) => {
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      if (cp >= 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return ''; }
      }
      return '';
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      if (cp >= 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return ''; }
      }
      return '';
    }
    if (named !== undefined) {
      const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
      if (mapped !== undefined) return mapped;
    }
    return m;
  });
}

function unescapeMarkdownDestination(raw: string): string {
  // CommonMark unescapes ASCII punctuation preceded by backslash and decodes HTML character references.
  const withoutAngles = raw.trim().replace(/^<|>$/g, '');
  const unescaped = withoutAngles.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
  return decodeHtmlCharRefs(unescaped);
}

function normalizeUriScheme(raw: string): string {
  return unescapeMarkdownDestination(raw)
    .replace(/[\x00-\x20]+/g, '')
    .toLowerCase();
}

function isForbiddenRichImageTarget(rawTarget: string): boolean {
  const target = normalizeUriScheme(rawTarget);
  return (
    target.startsWith('http://') ||
    target.startsWith('https://') ||
    target.startsWith('data:') ||
    target.startsWith('blob:') ||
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

/**
 * Strips fenced code blocks (backtick or tilde, >= 3 chars) and inline code spans
 * (matching N backticks) while preserving line structure for reference definitions.
 */
function stripMarkdownCodeForRichScan(content: string): {
  stripped: string;
  mermaidBlocks: string[];
} {
  const mermaidBlocks: string[] = [];
  const lines = content.split(/\r?\n/);
  const outLines: string[] = [];
  let inFence: { ch: string; len: number; isMermaid: boolean; buf: string[] } | null = null;

  for (const line of lines) {
    if (!inFence) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (openMatch) {
        const ch = openMatch[1][0];
        const info = openMatch[2].trim();
        // Backtick info strings cannot contain backticks in CommonMark
        if (ch === '`' && info.includes('`')) {
          outLines.push(line);
          continue;
        }
        inFence = {
          ch,
          len: openMatch[1].length,
          isMermaid: /^mermaid(?:\s|$)/i.test(info),
          buf: [],
        };
        outLines.push('');
        continue;
      }
      outLines.push(line);
    } else {
      const closeRe = new RegExp(`^[ ]{0,3}${inFence.ch}{${inFence.len},}[ \\t]*$`);
      if (closeRe.test(line)) {
        if (inFence.isMermaid) mermaidBlocks.push(inFence.buf.join('\n'));
        inFence = null;
      } else if (inFence.isMermaid) {
        inFence.buf.push(line);
      }
      outLines.push('');
    }
  }
  if (inFence && inFence.isMermaid) {
    mermaidBlocks.push(inFence.buf.join('\n'));
  }

  // Strip inline code spans respecting exact backtick counts (CommonMark §6.1)
  const joined = outLines.join('\n');
  let result = '';
  let i = 0;
  while (i < joined.length) {
    if (joined[i] === '`') {
      let tickLen = 0;
      while (i + tickLen < joined.length && joined[i + tickLen] === '`') tickLen += 1;
      let j = i + tickLen;
      let closed = -1;
      while (j < joined.length) {
        if (joined[j] === '`') {
          let closeLen = 0;
          while (j + closeLen < joined.length && joined[j + closeLen] === '`') closeLen += 1;
          if (closeLen === tickLen) {
            closed = j + closeLen;
            break;
          }
          j += closeLen;
        } else {
          j += 1;
        }
      }
      if (closed !== -1) {
        // Replace code span content with spaces (preserving newlines)
        result += joined.slice(i, closed).replace(/[^\n]/g, ' ');
        i = closed;
        continue;
      }
      result += joined.slice(i, i + tickLen);
      i += tickLen;
    } else {
      result += joined[i];
      i += 1;
    }
  }
  return { stripped: result, mermaidBlocks };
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
  const { stripped: withoutCode, mermaidBlocks } = stripMarkdownCodeForRichScan(content);

  // Validate any fenced mermaid code blocks embedded in rich UI markdown
  for (const block of mermaidBlocks) {
    const mermaidErr = validateRichMermaidCode(block);
    if (mermaidErr) return mermaidErr;
  }

  // Rich UI strict markdown mode: forbid raw HTML tags/comments (autolinks like <https://...> are allowed if scheme is safe)
  if (/<(?:\/[a-zA-Z][a-zA-Z0-9-]*\s*>|[a-zA-Z][a-zA-Z0-9-]*(?:[\s/][^>]*)?>|!--|!\[CDATA\[|\?)/i.test(withoutCode)) {
    return 'Raw HTML elements are forbidden inside rich UI markdown nodes.';
  }
  if (/[\s/]on[a-z]+\s*=/i.test(withoutCode)) {
    return 'Inline event handlers are forbidden inside rich UI markdown nodes.';
  }

  // Collect reference definitions (single-line and CommonMark multiline):
  // [label]:
  //   url "optional title"
  const definitions = new Map<string, string>();
  const refDefMatches = withoutCode.matchAll(/^[ ]{0,3}\[([^\]]+)\]:[ \t]*(?:\r?\n[ \t]*)?(<[^>\n]+>|[^\s]+)/gm);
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
  const inlineImgMatches = withoutCode.matchAll(
    /!\[[^\]]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g
  );
  for (const m of inlineImgMatches) {
    if (isForbiddenRichImageTarget(m[1])) {
      return `External or data-URI image reference '${m[1]}' is forbidden inside rich UI markdown nodes.`;
    }
  }

  // Reference-style markdown images: ![alt][ref], ![ref][], or shortcut ![ref]
  const refImgFullMatches = withoutCode.matchAll(/!\[([^\]]*)\]\[([^\]]*)\]/g);
  for (const m of refImgFullMatches) {
    const refId = normalizeRefLabel(m[2] || m[1]);
    const target = definitions.get(refId);
    if (target && isForbiddenRichImageTarget(target)) {
      return `External or data-URI reference image '${target}' is forbidden inside rich UI markdown nodes.`;
    }
  }
  const refImgShortcutMatches = withoutCode.matchAll(/!\[([^\]]+)\](?![([:])/g);
  for (const m of refImgShortcutMatches) {
    const refId = normalizeRefLabel(m[1]);
    const target = definitions.get(refId);
    if (target && isForbiddenRichImageTarget(target)) {
      return `External or data-URI reference image '${target}' is forbidden inside rich UI markdown nodes.`;
    }
  }

  // Inline markdown links [text](url) (external https:// links remain allowed; javascript:/data:/vbscript: forbidden)
  const linkMatches = withoutCode.matchAll(
    /(?<!!)\[[^\]]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g
  );
  for (const m of linkMatches) {
    if (isForbiddenRichLinkTarget(m[1])) {
      return `Forbidden URI scheme in markdown link '${m[1]}'.`;
    }
  }

  // Markdown autolinks <javascript:...> / <data:...> / <vbscript:...>
  const autoLinkMatches = withoutCode.matchAll(/<\s*([^>\s]+)\s*>/g);
  for (const m of autoLinkMatches) {
    if (isForbiddenRichLinkTarget(m[1])) {
      return `Forbidden URI scheme in markdown autolink '${m[1]}'.`;
    }
  }

  return null;
}
