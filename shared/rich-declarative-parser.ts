import type {
  RichAction,
  RichDocumentV1,
  RichNode,
  RichSourceEntry,
  RichStateValue,
} from './rich-schema.js';

type RichSvgSceneNode = Extract<RichNode, { type: 'svg_scene' }>;
type RichTabItem = Extract<RichNode, { type: 'tabs' }>['items'][number];

export const DECLARATIVE_UI_NODE_TYPES = new Set<RichNode['type']>([
  // Layout (10)
  'stack', 'grid', 'columns', 'container', 'card', 'divider', 'spacer', 'scroll_area', 'carousel', 'responsive_box',
  // Display (19)
  'text', 'caption', 'note', 'quote', 'emphasis', 'heading', 'markdown', 'icon', 'badge', 'status',
  'stat', 'kpi_card', 'progress', 'list', 'checklist', 'steps', 'timeline', 'data_table', 'source_attribution',
  // Diagram (4)
  'map', 'plot_3d', 'mermaid', 'svg_scene', 'node_edge_diagram',
  // Chart (1)
  'chart',
  // Control (20)
  'button', 'clickable', 'selectable_card', 'text_input', 'textarea', 'number_input', 'slider',
  'checkbox', 'toggle', 'radio_group', 'select', 'segmented', 'date_input', 'time_input', 'tabs', 'collapsible',
  'popover', 'tooltip', 'form', 'timer', 'flashcard',
  // Media & Document (5)
  'editable_draft', 'code_block', 'diff_block', 'math_block', 'media_asset',
]);

/** Leaf components whose inner body is raw text (never child `<ui:*>` tags). */
const RAW_TEXT_BODY_PROP: Readonly<Record<string, string>> = {
  text: 'content',
  caption: 'content',
  note: 'content',
  quote: 'content',
  emphasis: 'content',
  heading: 'content',
  markdown: 'content',
  code_block: 'code',
  math_block: 'tex',
  mermaid: 'code',
};

const PLAIN_EXPR_STRING_PROPS = new Set(['visibleWhen', 'disabledWhen', 'selectedWhen']);

const ACTION_ARRAY_PROPS = new Set([
  'onClick',
  'onChange',
  'onSubmit',
  'onRowSelect',
  'onNodeSelect',
  'onPointSelect',
]);

const RICH_VALUE_PROPS = new Set([
  'title', 'subtitle', 'summary', 'label', 'content', 'value', 'unit', 'delta', 'deltaTone',
  'missingReason', 'asOf', 'fetchedAt', 'max', 'min', 'step', 'items', 'rows',
  'code', 'tex', 'markers', 'points', 'segments', 'nodes', 'edges', 'categories', 'options', 'oldText', 'newText',
  'artifactId', 'alt', 'caption', 'ariaLabel', 'badge', 'durationSeconds', 'front', 'back', 'hint',
]);

type DeclarativeMemoPreview = { label: string; placeholder?: string; count?: string; embedded?: true };
type DeclarativeCardPreview = { title: string; memo?: DeclarativeMemoPreview };
type DeclarativeChartPreview = { title: string; statefulScope?: true };
type ProgressiveChartPreview = { title: string; document?: RichDocumentV1 };


export type DeclarativeUiSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'ui'; raw: string; document: RichDocumentV1; key: string; chartRevisions?: RichDocumentV1[]; cardPreview?: DeclarativeCardPreview; chartPreview?: DeclarativeChartPreview; progressiveChart?: ProgressiveChartPreview }
  | { kind: 'ui_pending'; raw: string; key: string; cardPreview?: DeclarativeCardPreview; chartPreview?: DeclarativeChartPreview; progressiveChart?: ProgressiveChartPreview }
  | { kind: 'ui_invalid'; raw: string; error: string; key: string };

export interface SplitDeclarativeUiOptions {
  isStreaming?: boolean;
}

export interface ParseDeclarativeUiResult {
  ok: true;
  document: RichDocumentV1;
  chartStreamKey?: string;
}

export interface ParseDeclarativeUiFailure {
  ok: false;
  error: string;
}

const NOT_LITERAL = Symbol('NOT_LITERAL');

// ── Lightweight JSON5 / JS-literal parser (no eval, no Function) ─────────────

class LiteralParser {
  private pos = 0;
  constructor(private readonly src: string) {}

  parseAll(): unknown | typeof NOT_LITERAL {
    this.skipWs();
    if (this.pos >= this.src.length) return NOT_LITERAL;
    const val = this.parseValue();
    if (val === NOT_LITERAL) return NOT_LITERAL;
    this.skipWs();
    if (this.pos !== this.src.length) return NOT_LITERAL;
    return val;
  }

  private skipWs(): void {
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        this.pos++;
      } else {
        break;
      }
    }
  }

  private parseValue(): unknown | typeof NOT_LITERAL {
    this.skipWs();
    if (this.pos >= this.src.length) return NOT_LITERAL;
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") return this.parseString(ch);
    if (ch === '[') return this.parseArray();
    if (ch === '{') return this.parseObject();
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    if (this.src.startsWith('true', this.pos) && !isIdentPart(this.src[this.pos + 4])) {
      this.pos += 4;
      return true;
    }
    if (this.src.startsWith('false', this.pos) && !isIdentPart(this.src[this.pos + 5])) {
      this.pos += 5;
      return false;
    }
    if (this.src.startsWith('null', this.pos) && !isIdentPart(this.src[this.pos + 4])) {
      this.pos += 4;
      return null;
    }
    return NOT_LITERAL;
  }

  private parseString(quote: '"' | "'"): string | typeof NOT_LITERAL {
    this.pos++; // skip opening quote
    let out = '';
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos++];
      if (ch === quote) return out;
      if (ch === '\\') {
        if (this.pos >= this.src.length) return NOT_LITERAL;
        const esc = this.src[this.pos++];
        switch (esc) {
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case '\\': out += '\\'; break;
          case '"': out += '"'; break;
          case "'": out += "'"; break;
          case '/': out += '/'; break;
          case 'u': {
            const hex = this.src.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) return NOT_LITERAL;
            out += String.fromCharCode(Number.parseInt(hex, 16));
            this.pos += 4;
            break;
          }
          default:
            out += esc;
        }
      } else {
        out += ch;
      }
    }
    return NOT_LITERAL;
  }

  private parseNumber(): number | typeof NOT_LITERAL {
    const slice = this.src.slice(this.pos);
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(slice);
    if (!match) return NOT_LITERAL;
    const nextChar = this.src[this.pos + match[0].length];
    if (isIdentPart(nextChar)) return NOT_LITERAL;
    const num = Number(match[0]);
    if (!Number.isFinite(num)) return NOT_LITERAL;
    this.pos += match[0].length;
    return num;
  }

  private parseArray(): unknown[] | typeof NOT_LITERAL {
    this.pos++; // '['
    const arr: unknown[] = [];
    this.skipWs();
    if (this.src[this.pos] === ']') {
      this.pos++;
      return arr;
    }
    while (this.pos < this.src.length) {
      const item = this.parseValue();
      if (item === NOT_LITERAL) return NOT_LITERAL;
      arr.push(item);
      this.skipWs();
      if (this.src[this.pos] === ',') {
        this.pos++;
        this.skipWs();
        if (this.src[this.pos] === ']') {
          this.pos++;
          return arr;
        }
      } else if (this.src[this.pos] === ']') {
        this.pos++;
        return arr;
      } else {
        return NOT_LITERAL;
      }
    }
    return NOT_LITERAL;
  }

  private parseObject(): Record<string, unknown> | typeof NOT_LITERAL {
    this.pos++; // '{'
    const obj: Record<string, unknown> = Object.create(null);
    this.skipWs();
    if (this.src[this.pos] === '}') {
      this.pos++;
      return { ...obj };
    }
    while (this.pos < this.src.length) {
      this.skipWs();
      let key: string | typeof NOT_LITERAL = NOT_LITERAL;
      const ch = this.src[this.pos];
      if (ch === '"' || ch === "'") {
        key = this.parseString(ch);
      } else if (isIdentStart(ch)) {
        const start = this.pos;
        this.pos++;
        while (this.pos < this.src.length && isIdentPart(this.src[this.pos])) this.pos++;
        key = this.src.slice(start, this.pos);
      }
      if (key === NOT_LITERAL) return NOT_LITERAL;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return NOT_LITERAL;
      this.skipWs();
      if (this.src[this.pos] !== ':') return NOT_LITERAL;
      this.pos++;
      const val = this.parseValue();
      if (val === NOT_LITERAL) return NOT_LITERAL;
      obj[key] = val;
      this.skipWs();
      if (this.src[this.pos] === ',') {
        this.pos++;
        this.skipWs();
        if (this.src[this.pos] === '}') {
          this.pos++;
          return { ...obj };
        }
      } else if (this.src[this.pos] === '}') {
        this.pos++;
        return { ...obj };
      } else {
        return NOT_LITERAL;
      }
    }
    return NOT_LITERAL;
  }
}

function isIdentStart(ch: string | undefined): boolean {
  if (!ch) return false;
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '-';
}

function parseJsLiteral(raw: string): unknown | typeof NOT_LITERAL {
  return new LiteralParser(raw).parseAll();
}

// ── Tag AST & Recursive-Descent Parser ───────────────────────────────────────

interface ParsedTagElement {
  tagName: string; // 'ui' | 'ui:stack' | 'ui:slot' | 'ui:tab' | ...
  attrs: Record<string, unknown>;
  children: Array<ParsedTagElement | string>;
}

function unescapeAttrString(raw: string): string {
  return raw.replace(/\\(["'\\ntr])/g, (_, ch: string) => {
    switch (ch) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      default: return ch;
    }
  });
}

/**
 * Finds the end index (exclusive) of a balanced `{...}` starting at `start` (where `src[start] === '{'`).
 * Returns -1 if unclosed.
 */
function findBalancedBraceEnd(src: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

/**
 * Finds the end of an opening tag `<tag ...>` or `<tag ... />` starting at `start` (`src[start] === '<'`).
 * Respects quotes and `{...}` attribute expressions.
 * Returns `{ end, selfClosing }` or `null` if incomplete/unclosed.
 */
function scanOpeningTagEnd(
  src: string, start: number, recovery?: { interruptedAt?: number }
): { end: number; selfClosing: boolean } | null {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '{') {
      const braceEnd = findBalancedBraceEnd(src, i);
      if (braceEnd < 0) return null;
      i = braceEnd;
      continue;
    }
    if (ch === '<') {
      if (recovery) recovery.interruptedAt = i;
      return null; // A new tag cannot continue an unquoted opening tag.
    }
    if (ch === '/' && src[i + 1] === '>') {
      return { end: i + 2, selfClosing: true };
    }
    if (ch === '>') {
      return { end: i + 1, selfClosing: false };
    }
    i++;
  }
  return null;
}

function matchUiTagStart(src: string, pos: number): string | null {
  if (src[pos] !== '<') return null;
  if (src[pos + 1] !== 'u' || src[pos + 2] !== 'i') return null;
  const ch3 = src[pos + 3];
  // `<ui` followed by whitespace, `>`, or `/`
  if (ch3 === ' ' || ch3 === '\t' || ch3 === '\n' || ch3 === '\r' || ch3 === '>' || ch3 === '/') {
    return 'ui';
  }
  // `<ui:<name>`
  if (ch3 === ':') {
    const slice = src.slice(pos + 4);
    const m = /^([a-z][a-z0-9_]*)(?=[\s/>]|$)/.exec(slice);
    if (m) return `ui:${m[1]}`;
  }
  return null;
}

/**
 * Scans from `start` (pointing at `<ui` or `<ui:<name>`) to the end of the balanced UI block.
 * Returns boundaries if complete, or `null` if incomplete (unclosed).
 */
function scanDeclarativeUiBlock(
  src: string,
  start: number,
  recovery?: { atEof: boolean; boundary?: number }
): { end: number; openingEnd: number } | null {
  const rootTag = matchUiTagStart(src, start);
  if (!rootTag) return null;

  const openInfo = scanOpeningTagEnd(src, start);
  if (!openInfo) return null;
  if (openInfo.selfClosing) return { end: openInfo.end, openingEnd: openInfo.end };

  // Raw-text leaf component: scan directly for `</ui:<name>>`
  const subName = rootTag.startsWith('ui:') ? rootTag.slice(3) : '';
  if (subName && subName in RAW_TEXT_BODY_PROP) {
    const closeToken = `</${rootTag}>`;
    const closeIdx = src.indexOf(closeToken, openInfo.end);
    if (closeIdx < 0) return null;
    return { end: closeIdx + closeToken.length, openingEnd: openInfo.end };
  }

  const stack: string[] = [rootTag];
  // This boundary is consulted only if the entire root has no closing tag.
  // A child component alone is never evidence that its parent is broken.
  const noteBoundary = (pos: number) => {
    if (!recovery || recovery.boundary !== undefined) return;
    let lineStart = pos;
    while (lineStart > openInfo.end && (src[lineStart - 1] === ' ' || src[lineStart - 1] === '\t')) lineStart--;
    // Preserve indentation for the outer Markdown scanner (notably fences).
    recovery.boundary = src[lineStart - 1] === '\n' ? lineStart : pos;
  };
  let i = openInfo.end;

  while (i < src.length && stack.length > 0) {
    const nextLt = src.indexOf('<', i);
    const textEnd = nextLt < 0 ? src.length : nextLt;
    // The only non-raw-text body that intentionally accepts literal content
    // is a slot. Elsewhere this separates an unclosed declaration from prose.
    if (recovery && stack[stack.length - 1] !== 'ui:slot') {
      const proseOffset = src.slice(i, textEnd).search(/\S/);
      if (proseOffset >= 0) noteBoundary(i + proseOffset);
    }
    if (nextLt < 0) return null;
    i = nextLt;

    // Closing tag `</ui>` or `</ui:...>`
    if (src[i + 1] === '/') {
      const m = /^<\/(ui(?::[a-z][a-z0-9_]*)?)\s*>/.exec(src.slice(i));
      if (m) {
        const closingTag = m[1];
        if (stack[stack.length - 1] === closingTag) {
          stack.pop();
          i += m[0].length;
          continue;
        }
        // Mismatched closing tag: still advance so parser can report a clean syntax error
        const idx = stack.lastIndexOf(closingTag);
        if (idx >= 0) {
          stack.length = idx;
          i += m[0].length;
          continue;
        }
        // This cannot close an open element. Keep the stray close with the
        // invalid block rather than reporting a waiting UI until EOF.
        noteBoundary(i + m[0].length);
        i += m[0].length;
        continue;
      }
      if (/^<\/(?:u(?:i(?::[a-z0-9_]*)?)?)?\s*$/.test(src.slice(i))) return null;
      i++;
      continue;
    }

    // Nested `<ui...>` opening tag
    const nestedTag = matchUiTagStart(src, i);
    if (nestedTag) {
      // A <ui> scope can only be top-level, never a component child.
      if (nestedTag === 'ui') noteBoundary(i);
      const nestedOpen = scanOpeningTagEnd(src, i);
      if (!nestedOpen) {
        const boundary = recovery?.atEof ? findDetachedParagraph(src, i) : undefined;
        if (boundary !== undefined) noteBoundary(boundary);
        return null;
      }
      if (nestedOpen.selfClosing) {
        i = nestedOpen.end;
        continue;
      }
      const nestedSub = nestedTag.startsWith('ui:') ? nestedTag.slice(3) : '';
      if (nestedSub && nestedSub in RAW_TEXT_BODY_PROP) {
        const closeToken = `</${nestedTag}>`;
        const closeIdx = src.indexOf(closeToken, nestedOpen.end);
        if (closeIdx < 0) {
          const boundary = recovery?.atEof ? findDetachedParagraph(src, nestedOpen.end) : undefined;
          if (boundary !== undefined) noteBoundary(boundary);
          return null;
        }
        i = closeIdx + closeToken.length;
        continue;
      }
      stack.push(nestedTag);
      i = nestedOpen.end;
      continue;
    }

    if (recovery && stack[stack.length - 1] !== 'ui:slot') {
      if (/^<(?:u(?:i(?::[a-z0-9_]*)?)?)?$/.test(src.slice(i))) return null;
      noteBoundary(i);
    }
    i++;
  }

  return stack.length === 0 ? { end: i, openingEnd: openInfo.end } : null;
}

/**
 * Missing raw delimiters and unterminated quoted attributes make the suffix
 * ambiguous during generation. At EOF, recover a paragraph separated by a
 * blank line only if it leads to a complete independent <ui> scope. Never
 * scan inside a normally delimited raw component.
 */
function findDetachedParagraph(src: string, from: number): number | undefined {
  const tail = src.slice(from);
  const paragraphThenScope = /\r?\n[ \t]*\r?\n((?: {0,3}[^\s<>`~][^\r\n]*\r?\n)+)(?:[ \t]*\r?\n)* {0,3}(?=<ui(?=[\s/>]))/g;
  for (const match of tail.matchAll(paragraphThenScope)) {
    const matchStart = from + (match.index ?? 0);
    const wrapper = matchStart + match[0].length;
    const end = scanDeclarativeUiBlock(src, wrapper)?.end;
    if (end && parseDeclarativeUiBlock(src.slice(wrapper, end)).ok) {
      const separator = /^\r?\n[ \t]*\r?\n/.exec(match[0]);
      return matchStart + (separator?.[0].length ?? 0);
    }
  }
  return undefined;
}

class TagTreeParser {
  private pos = 0;
  constructor(private readonly src: string) {}

  parseRoot(): ParsedTagElement {
    this.skipWs();
    const el = this.parseElement();
    this.skipWs();
    if (this.pos < this.src.length) {
      throw new Error(`Unexpected trailing content after <${el.tagName}>`);
    }
    return el;
  }

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) this.pos++;
  }

  parseOpening(): { tagName: string; attrs: Record<string, unknown>; selfClosing: boolean } {
    const tagName = matchUiTagStart(this.src, this.pos);
    if (!tagName) {
      throw new Error(`Expected <ui> or <ui:*> tag at offset ${this.pos}`);
    }
    this.pos += 1 + tagName.length;
    const attrs = this.parseAttributes(tagName);
    this.skipWs();

    if (this.src[this.pos] === '/' && this.src[this.pos + 1] === '>') {
      this.pos += 2;
      return { tagName, attrs, selfClosing: true };
    }
    if (this.src[this.pos] !== '>') {
      throw new Error(`Expected '>' or '/>' to close <${tagName}> at offset ${this.pos}`);
    }
    this.pos++; // '>'
    return { tagName, attrs, selfClosing: false };
  }

  private parseElement(): ParsedTagElement {
    const { tagName, attrs, selfClosing } = this.parseOpening();
    if (selfClosing) return { tagName, attrs, children: [] };

    const subName = tagName.startsWith('ui:') ? tagName.slice(3) : '';
    if (subName && subName in RAW_TEXT_BODY_PROP) {
      const closeToken = `</${tagName}>`;
      const closeIdx = this.src.indexOf(closeToken, this.pos);
      if (closeIdx < 0) {
        throw new Error(`Unclosed <${tagName}> tag`);
      }
      const rawBody = this.src.slice(this.pos, closeIdx);
      this.pos = closeIdx + closeToken.length;
      return { tagName, attrs, children: rawBody.length > 0 ? [rawBody] : [] };
    }

    const children: Array<ParsedTagElement | string> = [];
    while (this.pos < this.src.length) {
      if (this.src[this.pos] === '<' && this.src[this.pos + 1] === '/') {
        const m = /^<\/(ui(?::[a-z][a-z0-9_]*)?)\s*>/.exec(this.src.slice(this.pos));
        if (m) {
          if (m[1] !== tagName) {
            throw new Error(`Mismatched closing tag </${m[1]}> for <${tagName}>`);
          }
          this.pos += m[0].length;
          return { tagName, attrs, children };
        }
      }

      if (matchUiTagStart(this.src, this.pos)) {
        children.push(this.parseElement());
        continue;
      }

      // Collect text up to the next `<ui` or `</ui`
      const textStart = this.pos;
      this.pos++;
      while (this.pos < this.src.length) {
        if (this.src[this.pos] === '<') {
          if (matchUiTagStart(this.src, this.pos)) break;
          if (/^<\/ui(?::[a-z][a-z0-9_]*)?\s*>/.test(this.src.slice(this.pos))) break;
        }
        this.pos++;
      }
      const chunk = this.src.slice(textStart, this.pos);
      if (chunk.trim().length > 0) {
        children.push(chunk);
      }
    }

    throw new Error(`Unclosed <${tagName}> tag`);
  }

  private parseAttributes(tagName: string): Record<string, unknown> {
    const attrs: Record<string, unknown> = {};
    while (this.pos < this.src.length) {
      this.skipWs();
      const ch = this.src[this.pos];
      if (!ch || ch === '>' || (ch === '/' && this.src[this.pos + 1] === '>')) {
        break;
      }
      const nameMatch = /^([a-zA-Z_][a-zA-Z0-9_-]*)/.exec(this.src.slice(this.pos));
      if (!nameMatch) {
        throw new Error(`Invalid attribute in <${tagName}> near "${this.src.slice(this.pos, this.pos + 20)}"`);
      }
      const attrName = nameMatch[1];
      if (attrName === '__proto__' || attrName === 'constructor' || attrName === 'prototype') {
        throw new Error(`Forbidden attribute name "${attrName}" in <${tagName}>`);
      }
      this.pos += attrName.length;
      this.skipWs();

      if (this.src[this.pos] !== '=') {
        // Boolean shorthand
        attrs[attrName] = true;
        continue;
      }
      this.pos++; // '='
      this.skipWs();

      const valCh = this.src[this.pos];
      if (valCh === '"' || valCh === "'") {
        const quote = valCh;
        this.pos++;
        const start = this.pos;
        while (this.pos < this.src.length) {
          if (this.src[this.pos] === '\\') {
            this.pos += 2;
            continue;
          }
          if (this.src[this.pos] === quote) break;
          this.pos++;
        }
        if (this.src[this.pos] !== quote) {
          throw new Error(`Unterminated string for attribute "${attrName}" in <${tagName}>`);
        }
        const rawStr = this.src.slice(start, this.pos);
        this.pos++;
        attrs[attrName] = unescapeAttrString(rawStr);
        continue;
      }

      if (valCh === '{') {
        const braceEnd = findBalancedBraceEnd(this.src, this.pos);
        if (braceEnd < 0) {
          throw new Error(`Unterminated '{...}' for attribute "${attrName}" in <${tagName}>`);
        }
        const innerRaw = this.src.slice(this.pos + 1, braceEnd - 1).trim();
        this.pos = braceEnd;
        attrs[attrName] = decodeBraceAttribute(tagName, attrName, innerRaw);
        continue;
      }

      throw new Error(`Expected quoted string or '{...}' for attribute "${attrName}" in <${tagName}>`);
    }
    return attrs;
  }
}

function decodeBraceAttribute(tagName: string, attrName: string, innerRaw: string): unknown {
  if (!innerRaw) {
    throw new Error(`Empty expression for attribute "${attrName}" in <${tagName}>`);
  }

  const literal = parseJsLiteral(innerRaw);

  // Plain expression string attributes (`visibleWhen`, `disabledWhen`, `selectedWhen`)
  if (PLAIN_EXPR_STRING_PROPS.has(attrName)) {
    if (typeof literal === 'string') return literal;
    if (
      literal !== NOT_LITERAL &&
      literal &&
      typeof literal === 'object' &&
      !Array.isArray(literal) &&
      Object.keys(literal as Record<string, unknown>).length === 1 &&
      typeof (literal as Record<string, unknown>).expr === 'string'
    ) {
      return (literal as Record<string, unknown>).expr;
    }
    return innerRaw;
  }

  if (literal !== NOT_LITERAL) {
    // Normalize single-action object to `[action]` for action array props
    if (
      ACTION_ARRAY_PROPS.has(attrName) &&
      literal &&
      typeof literal === 'object' &&
      !Array.isArray(literal) &&
      typeof (literal as Record<string, unknown>).type === 'string'
    ) {
      return [literal];
    }
    return literal;
  }

  // Non-literal expression inside `{...}`: for RichValue props (not `tabs.items`), wrap as `{ expr }`
  const isTabsItems = tagName === 'ui:tabs' && attrName === 'items';
  if (!isTabsItems && RICH_VALUE_PROPS.has(attrName)) {
    return { expr: innerRaw };
  }

  throw new Error(`Could not parse attribute "${attrName}" in <${tagName}> as literal or expression`);
}

// ── AST -> RichDocumentV1 Conversion ─────────────────────────────────────────

class IdAllocator {
  private readonly used = new Set<string>();
  private counter = 1;

  collectExplicitIds(el: ParsedTagElement): void {
    if (typeof el.attrs.id === 'string' && el.attrs.id.trim().length > 0 && el.tagName !== 'ui:tab') {
      this.used.add(el.attrs.id.trim());
    }
    for (const child of el.children) {
      if (typeof child !== 'string') this.collectExplicitIds(child);
    }
  }

  next(): string {
    while (this.used.has(`n${this.counter}`)) this.counter++;
    const id = `n${this.counter++}`;
    this.used.add(id);
    return id;
  }
}

function normalizeRawTextBody(raw: string, preserveWhitespace: boolean): string {
  if (!preserveWhitespace) return raw.trim();
  // Strip single leading/trailing blank line commonly produced by multi-line tags
  return raw.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '');
}

function buildRichNode(el: ParsedTagElement, ids: IdAllocator): RichNode {
  if (!el.tagName.startsWith('ui:')) {
    throw new Error(`Expected <ui:*> component tag, got <${el.tagName}>`);
  }
  const nodeType = el.tagName.slice(3);
  if (!DECLARATIVE_UI_NODE_TYPES.has(nodeType as RichNode['type'])) {
    throw new Error(`Unsupported UI component <${el.tagName}>`);
  }

  const node: Record<string, unknown> = {
    ...el.attrs,
    type: nodeType,
    id: typeof el.attrs.id === 'string' && el.attrs.id.trim().length > 0 ? el.attrs.id.trim() : ids.next(),
  };

  // Leaf text-body components
  const rawBodyProp = RAW_TEXT_BODY_PROP[nodeType];
  if (rawBodyProp) {
    const rawText = el.children.filter((c): c is string => typeof c === 'string').join('');
    if (rawText.length > 0 && node[rawBodyProp] === undefined) {
      const preserveWs = nodeType === 'code_block' || nodeType === 'mermaid' || nodeType === 'markdown';
      node[rawBodyProp] = normalizeRawTextBody(rawText, preserveWs);
    }
    return node as unknown as RichNode;
  }

  const childElements = el.children.filter((c): c is ParsedTagElement => typeof c !== 'string');

  if (nodeType === 'card') {
    const bodyChildren: RichNode[] = [];
    for (const child of childElements) {
      if (child.tagName === 'ui:slot') {
        const slotName = typeof child.attrs.name === 'string' ? child.attrs.name : '';
        const slotChildEls = child.children.filter((c): c is ParsedTagElement => typeof c !== 'string');
        if (slotName === 'headerAction' && slotChildEls[0]) {
          node.headerAction = buildRichNode(slotChildEls[0], ids);
        } else if (slotName === 'footer' && slotChildEls[0]) {
          node.footer = buildRichNode(slotChildEls[0], ids);
        } else {
          throw new Error(`Unsupported or empty <ui:slot name="${slotName}"> inside <ui:card>`);
        }
      } else {
        bodyChildren.push(buildRichNode(child, ids));
      }
    }
    if (bodyChildren.length > 0 || !Array.isArray(node.children)) {
      node.children = bodyChildren;
    }
    return node as unknown as RichNode;
  }

  if (nodeType === 'tabs') {
    const tabEls = childElements.filter((c) => c.tagName === 'ui:tab');
    if (tabEls.length > 0) {
      const items: RichTabItem[] = tabEls.map((tabEl, idx) => {
        const tabId = typeof tabEl.attrs.id === 'string' && tabEl.attrs.id.trim() ? tabEl.attrs.id.trim() : `tab_${idx + 1}`;
        const tabLabel = tabEl.attrs.label ?? tabId;
        const tabContent = tabEl.children
          .filter((c): c is ParsedTagElement => typeof c !== 'string')
          .map((c) => buildRichNode(c, ids));
        return {
          id: tabId,
          label: tabLabel as RichTabItem['label'],
          ...(tabEl.attrs.badge !== undefined ? { badge: tabEl.attrs.badge as RichTabItem['badge'] } : {}),
          content: tabContent,
        };
      });
      node.items = items;
    }
    return node as unknown as RichNode;
  }

  if (nodeType === 'popover' || nodeType === 'tooltip') {
    const directNonSlot: ParsedTagElement[] = [];
    for (const child of childElements) {
      if (child.tagName === 'ui:slot') {
        const slotName = typeof child.attrs.name === 'string' ? child.attrs.name : '';
        const slotEls = child.children.filter((c): c is ParsedTagElement => typeof c !== 'string');
        if (slotName === 'trigger' && slotEls[0]) {
          node.trigger = buildRichNode(slotEls[0], ids);
        } else if (slotName === 'content') {
          if (slotEls.length > 0) {
            node.content = slotEls.map((c) => buildRichNode(c, ids));
          } else {
            const slotText = child.children.filter((c): c is string => typeof c === 'string').join('').trim();
            if (slotText) node.content = slotText;
          }
        } else {
          throw new Error(`Unsupported <ui:slot name="${slotName}"> inside <${el.tagName}>`);
        }
      } else {
        directNonSlot.push(child);
      }
    }
    if (!node.trigger && directNonSlot[0]) {
      node.trigger = buildRichNode(directNonSlot[0], ids);
    }
    return node as unknown as RichNode;
  }

  if (nodeType === 'media_asset') {
    const svgChild = childElements.find((c) => c.tagName === 'ui:svg_scene');
    if (svgChild && !node.svgScene) {
      node.svgScene = buildRichNode(svgChild, ids) as RichSvgSceneNode;
    }
    return node as unknown as RichNode;
  }

  if (childElements.length > 0) {
    node.children = childElements.map((c) => buildRichNode(c, ids));
  }

  return node as unknown as RichNode;
}

export function parseDeclarativeUiBlock(raw: string): ParseDeclarativeUiResult | ParseDeclarativeUiFailure {
  try {
    const ast = new TagTreeParser(raw).parseRoot();
    const ids = new IdAllocator();
    ids.collectExplicitIds(ast);

    if (ast.tagName === 'ui') {
      const childEls = ast.children.filter((c): c is ParsedTagElement => typeof c !== 'string');
      if (childEls.length === 0) {
        return { ok: false, error: '<ui> scope must contain at least one <ui:*> component' };
      }
      const builtChildren = childEls.map((c) => buildRichNode(c, ids));
      const root: RichNode =
        builtChildren.length === 1
          ? builtChildren[0]
          : {
              id: ids.next(),
              type: 'stack',
              direction: 'col',
              layout: { gap: 'md' },
              children: builtChildren,
            };

      const doc: RichDocumentV1 = {
        schemaVersion: 1,
        ...(ast.attrs.title !== undefined ? { title: ast.attrs.title as RichDocumentV1['title'] } : {}),
        ...(Array.isArray(ast.attrs.sources) ? { sources: ast.attrs.sources as RichSourceEntry[] } : {}),
        ...(ast.attrs.state && typeof ast.attrs.state === 'object' && !Array.isArray(ast.attrs.state)
          ? { state: ast.attrs.state as Record<string, RichStateValue> }
          : {}),
        ...(ast.attrs.computed && typeof ast.attrs.computed === 'object' && !Array.isArray(ast.attrs.computed)
          ? { computed: ast.attrs.computed as Record<string, string> }
          : {}),
        ...(Array.isArray(ast.attrs.referencedArtifactIds)
          ? { referencedArtifactIds: ast.attrs.referencedArtifactIds as string[] }
          : {}),
        root,
      };
      return { ok: true, document: doc };
    }

    // An opt-in transport identity for complete standalone chart snapshots.
    // Do not send this attribute into the RichDocument schema.
    const chartStreamKey = ast.attrs.streamKey;
    if (chartStreamKey !== undefined) {
      if (ast.tagName !== 'ui:chart' || typeof chartStreamKey !== 'string'
        || chartStreamKey.length < 1 || chartStreamKey.length > 64 || /[^A-Za-z0-9_-]/.test(chartStreamKey)
        || typeof ast.attrs.chartType !== 'string' || !['bar', 'line', 'pie', 'donut'].includes(ast.attrs.chartType)
        || ast.children.length > 0) {
        return { ok: false, error: 'streamKey requires a standalone bar, line, pie or donut snapshot' };
      }
      delete ast.attrs.streamKey;
    }
    const root = buildRichNode(ast, ids);
    const doc: RichDocumentV1 = {
      schemaVersion: 1,
      root,
    };
    return { ok: true, document: doc, ...(chartStreamKey === undefined ? {} : { chartStreamKey }) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid declarative UI syntax',
    };
  }
}

/* Expose presentation metadata for a bounded, empty local memo only. The
 * first field must itself have arrived in full and be parsed as a textarea;
 * no incomplete AST, dispatch or expression evaluator reaches the preview. */
function localMemoFieldPreview(
  rootAttrs: Record<string, unknown>, card: string, cardOpeningEnd: number,
): DeclarativeMemoPreview | undefined {
  const state = rootAttrs.state;
  if (Object.keys(rootAttrs).some(key => key !== 'state') || !state || typeof state !== 'object' || Array.isArray(state)) return;
  const keys = Object.keys(state);
  if (keys.length === 0 || keys.length > 24) return;
  const remaining = card.slice(cardOpeningEnd).trimStart();
  if (matchUiTagStart(remaining, 0) !== 'ui:textarea') return;
  const fieldEnd = scanOpeningTagEnd(remaining, 0);
  if (!fieldEnd?.selfClosing) return;
  const field = new TagTreeParser(remaining.slice(0, fieldEnd.end)).parseOpening().attrs;
  const bind = field.bind;
  // Other local keys may belong to later controls. They are not evaluated,
  // exposed or considered a source for this field preview.
  if (typeof bind !== 'string' || !/^[A-Za-z_]\w*$/.test(bind) ||
      !Object.hasOwn(state, bind) || (state as Record<string, unknown>)[bind] !== '') return;
  const literalLabel = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && value.length <= limit && !/[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value);
  if (Object.keys(field).some(key => !['id', 'label', 'bind', 'placeholder', 'maxLength'].includes(key)) ||
      !literalLabel(field.label, 120) || !field.label.trim() ||
      field.placeholder !== undefined && !literalLabel(field.placeholder, 120) ||
      field.maxLength !== undefined && (
        typeof field.maxLength !== 'number' || !Number.isInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > 50000
      )) return;
  const memo: DeclarativeMemoPreview = {
    label: field.label,
    ...(typeof field.placeholder === 'string' ? { placeholder: field.placeholder } : {}),
    ...(keys.length > 1 && { embedded: true }),
  };
  const next = remaining.slice(fieldEnd.end).trimStart();
  if (matchUiTagStart(next, 0) !== 'ui:text') return memo;
  const countEnd = scanOpeningTagEnd(next, 0);
  if (!countEnd?.selfClosing) return memo;
  try {
    const count = new TagTreeParser(next.slice(0, countEnd.end)).parseOpening().attrs;
    if (Object.keys(count).some(key => !['id', 'content'].includes(key))) return memo;
    const data = count.content;
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => key !== 'expr')) return memo;
    const expression = (data as Record<string, unknown>).expr;
    if (typeof expression !== 'string') return memo;
    const recognized = /^(['"])([^'"\\]{1,24})\1\s*\+\s*length\(\s*\$state\.([A-Za-z_]\w*)\s*\)$/.exec(expression.trim());
    if (recognized?.[3] === bind && literalLabel(recognized[2], 24)) memo.count = recognized[2] + '0';
  } catch {
    // A malformed or more general count cannot replace the valid field paint.
  }
  return memo;
}

/** An incomplete scope is never rendered or evaluated. Expose only the
 * literal title of a known default card at its first visible position. */
function cardHeadingPreview(raw: string, rootOpeningEnd: number): DeclarativeCardPreview | undefined {
  const maxOpeningLength = 4096;
  if (rootOpeningEnd > maxOpeningLength) return;
  try {
    let opening = new TagTreeParser(raw.slice(0, rootOpeningEnd)).parseOpening();
    let memo: DeclarativeMemoPreview | undefined;
    if (opening.tagName === 'ui') {
      // A document title or conditional layout would move this preview away
      // from the final card header; in those cases use the ordinary status.
      if (Object.entries(opening.attrs).some(([key, value]) => {
        if (key === 'state' || key === 'computed') return typeof value !== 'object' || value === null || Array.isArray(value);
        if (key === 'sources' || key === 'referencedArtifactIds') return !Array.isArray(value);
        return true;
      })) return;
      const firstChild = raw.slice(rootOpeningEnd, rootOpeningEnd + maxOpeningLength).trimStart();
      if (matchUiTagStart(firstChild, 0) !== 'ui:card') return;
      const childOpening = scanOpeningTagEnd(firstChild, 0);
      if (!childOpening) return;
      const rootAttrs = opening.attrs;
      opening = new TagTreeParser(firstChild.slice(0, childOpening.end)).parseOpening();
      try { memo = localMemoFieldPreview(rootAttrs, firstChild, childOpening.end); }
      catch { /* A bad child leaves the ordinary literal heading. */ }
    }
    if (opening.tagName !== 'ui:card' || Object.keys(opening.attrs).some(key => !['title', 'id'].includes(key))) return;
    const title = opening.attrs.title;
    if (typeof title === 'string' && title.trim() && title.length <= 120 && !/[<\x00-\x1f\x7f]/.test(title)) {
      return { title, ...(memo && { memo }) };
    }
  } catch {
    // Syntax/validation failures continue through the ordinary splitter.
  }
}

/** A complete first chart can supply its bounded literal caption while its
 * parent stream is still open. This is presentation metadata, not a partial
 * RichDocument: controls, plotted values and expressions are never evaluated
 * here. A committed layout still needs the exact chart-and-actions shape. */
function chartHeadingPreview(raw: string, rootOpeningEnd: number, streamingPending = false): DeclarativeChartPreview | undefined {
  const maxPreviewLength = 4096;
  const syntax = streamingPending ? raw.slice(0, maxPreviewLength) : raw;
  if (rootOpeningEnd > maxPreviewLength ||
      (!streamingPending && syntax.length - (syntax.endsWith('>') ? 1 : 0) > maxPreviewLength) ||
      matchUiTagStart(syntax, 0) !== 'ui') return;
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  try {
    const scope = new TagTreeParser(syntax.slice(0, rootOpeningEnd)).parseOpening();
    const state = record(scope.attrs.state);
    if (!state || Object.keys(scope.attrs).some(key => key !== 'state')) return;
    let remaining = syntax.slice(rootOpeningEnd).trimStart();
    const take = (tag: string) => {
      if (matchUiTagStart(remaining, 0) !== tag) return;
      const opening = scanOpeningTagEnd(remaining, 0);
      if (!opening?.selfClosing) return;
      const { attrs } = new TagTreeParser(remaining.slice(0, opening.end)).parseOpening();
      remaining = remaining.slice(opening.end).trimStart();
      return attrs;
    };
    const chart = take('ui:chart');
    if (!chart || chart.chartType !== 'bar' || (chart.legend !== undefined && chart.legend !== 'none') ||
        Object.keys(chart).some(key => !['id', 'title', 'chartType', 'legend', 'categories', 'series'].includes(key)) ||
        !Array.isArray(chart.series) || chart.series.length !== 1) return;
    const title = chart.title;
    if (typeof title !== 'string' || title !== title.trim() || !title.length || title.length > 120 ||
        /[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(title)) return;
    const data = record(record(chart.series[0])?.data);
    if (streamingPending) {
      const match = typeof data?.expr === 'string' ? /^\$state\.([A-Za-z_]\w*)$/.exec(data.expr) : null;
      const initial = match && Object.hasOwn(state, match[1]) ? state[match[1]] : undefined;
      if (!Array.isArray(initial) || !initial.length) return;
      return { title, statefulScope: true };
    }

    const add = take('ui:button');
    const reset = take('ui:button');
    if (!add || !reset || !/^<\/ui(?:\s*>|\s*)$/.test(remaining)) return;
    if ([add, reset].some(button =>
      Object.keys(button).some(key => !['id', 'label', 'icon', 'disabledWhen', 'onClick'].includes(key)) ||
      !Array.isArray(button.onClick) || button.onClick.length !== 1)) return;
    const update = record((add.onClick as unknown[])[0]);
    const restore = record((reset.onClick as unknown[])[0]);
    const key = update?.key;
    const initial = typeof key === 'string' && Object.hasOwn(state, key) ? state[key] : undefined;
    if (typeof key !== 'string' || !/^[A-Za-z_]\w*$/.test(key) ||
        !Array.isArray(initial) || !initial.length ||
        data?.expr !== '$state.' + key || update?.type !== 'set_state' || typeof update.valueExpr !== 'string' ||
        restore?.type !== 'reset_state' ||
        (restore.keys !== undefined && (!Array.isArray(restore.keys) || restore.keys.length !== 1 || restore.keys[0] !== key))) return;
    return { title, statefulScope: true };
  } catch {
    // Invalid input is handled by the ordinary parser/renderer, not previewed.
  }
}

/** Expose an early title only from the leading quoted attributes of an
 *  explicitly selected bar chart. Complex remainder is never parsed here. */
function progressiveLiteralTitle(source: string): string | undefined {
  let rest = source.replace(/^<ui:chart\s+/, '');
  if (rest === source) return;
  const values: Partial<Record<'id' | 'chartType' | 'title', string>> = {};
  for (let count = 0; count < 3; count++) {
    const start = /^(id|chartType|title)\s*=\s*(["'])/.exec(rest);
    if (!start) break;
    const key = start[1] as keyof typeof values;
    if (Object.hasOwn(values, key)) return;
    const quote = start[2];
    rest = rest.slice(start[0].length);
    let end = 0;
    for (; end < rest.length && rest[end] !== quote; end++) {
      if (rest[end] === '\\') {
        if (end + 1 === rest.length) break;
        end++;
      }
    }
    const closed = rest[end] === quote;
    if (!closed && key !== 'title') break;
    values[key] = unescapeAttrString(rest.slice(0, end));
    if (!closed) break;
    rest = rest.slice(end + 1).trimStart();
  }
  return values.chartType === 'bar' ? values.title : undefined;
}

/** Progressive presentation is opt-in and limited to one flat local chart
 *  layout. These are bounded prefixes of the authored source, not recovered
 *  Markdown, synthetic actions or executed partial expressions. The browser
 *  still validates each candidate as a complete RichDocument before drawing. */
function progressiveChartPreview(raw: string, rootOpeningEnd: number, complete: boolean): ProgressiveChartPreview | undefined {
  const analysisLimit = 4096;
  if (rootOpeningEnd > analysisLimit || (complete && raw.length > analysisLimit) ||
      matchUiTagStart(raw, 0) !== 'ui') return;
  // Once a long token consumes the preview budget, do not withdraw the
  // earlier completed rows. Freeze the bounded read-only prefix until close.
  if (!complete && raw.length > analysisLimit) raw = raw.slice(0, analysisLimit);
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const titleSafe = (title: string) => title.length <= 120 && title.trim() &&
    !/[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(title);
  const patterns: readonly (readonly string[])[] = [
    ['chart', 'button', 'button', 'caption'],
    ['chart', 'slider', 'button', 'button', 'caption'],
    ['chart', 'divider', 'slider', 'button', 'button', 'caption'],
  ];
  try {
    const opening = new TagTreeParser(raw.slice(0, rootOpeningEnd)).parseOpening();
    if (opening.attrs.preview !== 'progressive-chart' ||
      Object.keys(opening.attrs).some(key => !['preview', 'state', 'computed'].includes(key))) return;
    const state = record(opening.attrs.state);
    if (!state || (opening.attrs.computed !== undefined && !record(opening.attrs.computed))) return;
    const nodes: Array<{ type: string; attrs: Record<string, unknown> }> = [];
    let end = rootOpeningEnd;
    for (;;) {
      const rest = raw.slice(end);
      const remaining = rest.trimStart();
      if (!remaining || /^<\/ui(?:[\t\r\n ]*>?)?$/.test(remaining)) break;
      const type = matchUiTagStart(remaining, 0);
      if (!type) {
        if (!complete && /^<(?:\/u?i?|u?i?:?)?$/.test(remaining)) break;
        return;
      }
      const expected = patterns.filter(pattern => nodes.every((node, i) => pattern[i] === node.type))
        .flatMap(pattern => pattern[nodes.length] ? ['<ui:' + pattern[nodes.length]] : []);
      // The last name can itself straddle wire chunks. A known prefix keeps
      // all previously completed siblings, but not a completed unknown tag.
      if (!complete && expected.some(tag => tag.startsWith(remaining))) break;
      if (!expected.includes('<' + type)) return;
      const child = scanOpeningTagEnd(remaining, 0);
      if (!child) {
        if (complete) return;
        if (nodes.length === 0) {
          // The authored first properties identify the chart and its literal
          // title even while the quote is still being written. Do not show
          // partial escapes, expressions or any of the remaining attributes.
          const title = progressiveLiteralTitle(remaining);
          return title && titleSafe(title) ? { title } : undefined;
        }
        break;
      }
      if (!child.selfClosing) return;
      const { attrs } = new TagTreeParser(remaining.slice(0, child.end)).parseOpening();
      if (attrs.visibleWhen !== undefined || attrs.repeat !== undefined || attrs.layout !== undefined ||
          attrs.variant !== undefined) return;
      nodes.push({ type: type.slice(3), attrs });
      end += rest.length - remaining.length + child.end;
    }
    const chart = nodes[0]?.attrs;
    const title = chart?.title;
    if (typeof title !== 'string' || !titleSafe(title) || chart.chartType !== 'bar' ||
        chart.legend !== undefined && chart.legend !== 'none' ||
        Object.keys(chart).some(key => !['id', 'title', 'chartType', 'legend', 'categories', 'series', 'yAxis'].includes(key)) ||
        !Array.isArray(chart.series) || chart.series.length !== 1) return;
    const series = record(chart.series[0]);
    const axis = record(chart.yAxis);
    if (!series || Object.keys(series).some(key => !['key', 'label', 'data', 'colorToken'].includes(key)) ||
        chart.yAxis !== undefined && (!axis || Object.keys(axis).some(key => !['min', 'max', 'type'].includes(key)) ||
          axis.min !== 0 || typeof axis.max !== 'number' || !Number.isFinite(axis.max) || axis.max <= 0 ||
          (axis.type !== undefined && axis.type !== 'number'))) return;
    const data = record(series.data)?.expr;
    const rowsKey = typeof data === 'string' ? /^\$state\.([A-Za-z_]\w*)$/.exec(data)?.[1] : undefined;
    const initial = rowsKey && Object.hasOwn(state, rowsKey) ? state[rowsKey] : undefined;
    if (!rowsKey || !Array.isArray(initial) || initial.length < 2 || initial.length > 6) return;
    const buttons = nodes.filter(node => node.type === 'button');
    if (complete && (buttons.length !== 2 || !/^<\/ui\s*>$/.test(raw.slice(end).trim()))) return;
    const slider = nodes.find(node => node.type === 'slider')?.attrs;
    if (slider && (typeof slider.bind !== 'string' || slider.bind === rowsKey || !Object.hasOwn(state, slider.bind) ||
      typeof state[slider.bind] !== 'number' || slider.onChange !== undefined || slider.exactInput)) return;
    for (const [index, button] of buttons.entries()) {
      const actions = button.attrs.onClick;
      if (!Array.isArray(actions) || actions.length !== 1) return;
      const action = record(actions[0]);
      if (index === 0 ? action?.type !== 'set_state' || action.key !== rowsKey || typeof action.valueExpr !== 'string' :
        action?.type !== 'reset_state' || (action.keys !== undefined &&
          (!Array.isArray(action.keys) || !action.keys.includes(rowsKey)))) return;
    }
    // Close only the already-complete prefix. A non-emitted sibling is not
    // implied, and no unclosed control is normalized into an action.
    const parsed = parseDeclarativeUiBlock(raw.slice(0, end) + '</ui>');
    if (!parsed.ok) return;
    return { title, document: parsed.document };
  } catch {
    return;
  }
}

// ── Markdown-aware Streaming Segment Splitter ────────────────────────────────

function hashSegmentKey(index: number, raw: string): string {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `ui_${index}_${(h >>> 0).toString(36)}`;
}

/**
 * Splits assistant Markdown into interleaved `markdown` and declarative `<ui>` / `<ui:*>` segments.
 *
 * - Skips fenced code blocks (``` / ~~~), inline code spans (`...`), and display math (`$$...$$`).
 * - While `isStreaming` is true, holds only an incomplete trailing `<ui...` block as `ui_pending`
 *   so completed preceding Markdown and UI blocks render immediately.
 * - Never throws; malformed blocks emit `ui_invalid` scoped to that block only.
 */
interface LineContainerInfo {
  quoteDepth: number;
  hasListMarker: boolean;
  isBlank: boolean;
  /** Number of leading columns (spaces/tabs) after blockquote prefix before content (for indented code). */
  indentAfterQuote: number;
  /** Column indentation of list item content when hasListMarker is true (after blockquote prefix). */
  listContentIndent: number;
  /** Extra columns beyond list content indent on a list marker line (>= 4 means indented code). */
  indentAfterListMarker: number;
  /** Remainder after stripping blockquote prefixes and leading whitespace (without stripping list markers). */
  trimmedAfterQuote: string;
  /** Remainder after stripping blockquote prefixes, optional list marker, and leading whitespace. */
  trimmedAfterContainers: string;
  /** Leading spaces directly before trimmedAfterContainers when not inside a list/quote. */
  topLevelLeadingSpaces: number;
}

const ASCII_PUNCTUATION_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;

function isBackslashEscaped(src: string, idx: number): boolean {
  let backslashes = 0;
  for (let p = idx - 1; p >= 0 && src[p] === '\\'; p--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function advanceColumns(str: string, startCol = 0): number {
  let col = startCol;
  for (let idx = 0; idx < str.length; idx++) {
    col += str[idx] === '\t' ? 4 - (col % 4) : 1;
  }
  return col;
}

function analyzeLineContainers(rawLine: string): LineContainerInfo {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  let pos = 0;
  let quoteDepth = 0;

  // Strip optional blockquote prefixes (`^[ ]{0,3}>[ ]?`)
  while (pos < line.length) {
    let sp = 0;
    while (pos + sp < line.length && sp < 3 && line[pos + sp] === ' ') sp++;
    if (line[pos + sp] === '>') {
      quoteDepth++;
      pos += sp + 1;
      if (line[pos] === ' ') pos++;
    } else {
      break;
    }
  }

  const afterQuote = line.slice(pos);
  if (/^[ \t]*$/.test(afterQuote)) {
    return {
      quoteDepth,
      hasListMarker: false,
      isBlank: true,
      indentAfterQuote: 0,
      listContentIndent: 0,
      indentAfterListMarker: 0,
      trimmedAfterQuote: '',
      trimmedAfterContainers: '',
      topLevelLeadingSpaces: 0,
    };
  }

  // Compute column indentation after blockquote prefix (tab = 4 cols)
  let indentAfterQuote = 0;
  let wsEnd = 0;
  while (wsEnd < afterQuote.length && (afterQuote[wsEnd] === ' ' || afterQuote[wsEnd] === '\t')) {
    indentAfterQuote += afterQuote[wsEnd] === '\t' ? 4 - (indentAfterQuote % 4) : 1;
    wsEnd++;
  }

  const topLevelLeadingSpaces = quoteDepth === 0 ? indentAfterQuote : 0;
  const trimmedAfterQuote = afterQuote.slice(wsEnd);

  // Check optional list item marker (`- `, `* `, `+ `, `1. `, `1) `)
  let rest = afterQuote;
  let hasListMarker = false;
  let listContentIndent = 0;
  let indentAfterListMarker = 0;
  const listMatch = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+|$)/.exec(rest);
  if (listMatch && indentAfterQuote <= 3) {
    hasListMarker = true;
    const afterMarkerCol = advanceColumns(listMatch[2], indentAfterQuote);
    const totalAfterSpacesCol = advanceColumns(listMatch[3], afterMarkerCol);
    const spacesAfterMarker = totalAfterSpacesCol - afterMarkerCol;
    if (spacesAfterMarker >= 5) {
      listContentIndent = afterMarkerCol + 1;
      indentAfterListMarker = spacesAfterMarker - 1;
    } else {
      listContentIndent = afterMarkerCol + Math.max(1, spacesAfterMarker);
      indentAfterListMarker = 0;
    }
    rest = rest.slice(listMatch[0].length);
  }

  return {
    quoteDepth,
    hasListMarker,
    isBlank: false,
    indentAfterQuote,
    listContentIndent,
    indentAfterListMarker,
    trimmedAfterQuote,
    trimmedAfterContainers: rest.trimStart(),
    topLevelLeadingSpaces,
  };
}

function matchFenceOpen(trimmed: string): { char: '`' | '~'; len: number } | null {
  const ch = trimmed[0];
  if (ch !== '`' && ch !== '~') return null;
  let len = 0;
  while (trimmed[len] === ch) len++;
  if (len < 3) return null;
  // CommonMark §4.5: backtick fence info string cannot contain backticks
  if (ch === '`' && trimmed.slice(len).includes('`')) return null;
  return { char: ch, len };
}

function matchFenceClose(trimmed: string, fenceChar: '`' | '~', fenceLen: number): boolean {
  if (trimmed[0] !== fenceChar) return false;
  let len = 0;
  while (trimmed[len] === fenceChar) len++;
  if (len < fenceLen) return false;
  return /^[ \t]*$/.test(trimmed.slice(len));
}

function findInlineCodeClose(src: string, start: number, ticks: number): number {
  let pos = start + ticks;
  while (pos < src.length) {
    if (src[pos] === '`') {
      let run = 0;
      while (src[pos + run] === '`') run++;
      if (run === ticks) {
        return pos;
      }
      pos += run;
    } else {
      pos++;
    }
  }
  return -1;
}

export function splitMarkdownWithDeclarativeUi(
  markdown: string,
  options: SplitDeclarativeUiOptions = {}
): DeclarativeUiSegment[] {
  if (!markdown || (!markdown.includes('<ui') && !(options.isStreaming && /<u?$/.test(markdown)))) {
    return markdown ? [{ kind: 'markdown', text: markdown }] : [];
  }

  const isStreaming = options.isStreaming === true;
  const segments: DeclarativeUiSegment[] = [];
  const streamedCharts = new Map<string, { type: unknown; revisions: RichDocumentV1[] }>();
  let mdStart = 0;
  let i = 0;
  let uiIndex = 0;

  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;
  let activeFenceQuoteDepth = 0;
  let activeFenceBaseIndent = 0;
  let inParagraph = false;
  let inListContext = false;
  let listContentIndent = 0;
  let atLineStart = true;

  const flushMarkdown = (endIdx: number) => {
    if (endIdx > mdStart) {
      const text = markdown.slice(mdStart, endIdx);
      if (text.length > 0) {
        const prev = segments[segments.length - 1];
        if (prev && prev.kind === 'markdown') {
          prev.text += text;
        } else {
          segments.push({ kind: 'markdown', text });
        }
      }
    }
  };

  while (i < markdown.length) {
    // 1. Line-start Markdown block detection (fences in top-level/quote/list + indented code blocks)
    if (atLineStart) {
      const nl = markdown.indexOf('\n', i);
      const lineEnd = nl >= 0 ? nl : markdown.length;
      const nextLineStart = nl >= 0 ? nl + 1 : markdown.length;
      const rawLine = markdown.slice(i, lineEnd);
      const info = analyzeLineContainers(rawLine);

      // Handle active fenced code block (including inside blockquotes and lists)
      if (activeFenceChar !== null) {
        if (activeFenceQuoteDepth > 0 && info.quoteDepth < activeFenceQuoteDepth) {
          // Blockquote terminated, which closes the fence in CommonMark
          activeFenceChar = null;
          activeFenceLen = 0;
          activeFenceQuoteDepth = 0;
          activeFenceBaseIndent = 0;
          // Fall through to process this line normally
        } else {
          // CommonMark §4.5: closing code fence may be indented at most 3 spaces relative to its containing block.
          const relativeCloseIndent = info.indentAfterQuote - activeFenceBaseIndent;
          if (
            !info.isBlank &&
            relativeCloseIndent <= 3 &&
            matchFenceClose(info.trimmedAfterQuote, activeFenceChar, activeFenceLen)
          ) {
            activeFenceChar = null;
            activeFenceLen = 0;
            activeFenceQuoteDepth = 0;
            activeFenceBaseIndent = 0;
            inParagraph = false;
          }
          i = nextLineStart;
          atLineStart = true;
          continue;
        }
      }

      if (info.isBlank) {
        inParagraph = false;
        inListContext = false;
        listContentIndent = 0;
        i = nextLineStart;
        atLineStart = true;
        continue;
      }

      if (info.hasListMarker) {
        inListContext = true;
        listContentIndent = info.listContentIndent;
        inParagraph = false;
      } else if (inListContext && info.indentAfterQuote < listContentIndent) {
        inListContext = false;
        listContentIndent = 0;
      }

      // Check fenced code block opening (top-level, inside blockquote, or inside list item)
      const fenceContainerBaseIndent = info.hasListMarker
        ? info.listContentIndent
        : inListContext
          ? listContentIndent
          : 0;
      const fenceRelativeIndent = info.hasListMarker
        ? info.indentAfterListMarker
        : info.indentAfterQuote - fenceContainerBaseIndent;
      const canOpenFence = fenceRelativeIndent <= 3;

      if (canOpenFence) {
        const fence = matchFenceOpen(info.trimmedAfterContainers);
        if (fence) {
          activeFenceChar = fence.char;
          activeFenceLen = fence.len;
          activeFenceQuoteDepth = info.quoteDepth;
          activeFenceBaseIndent = fenceContainerBaseIndent;
          inParagraph = false;
          i = nextLineStart;
          atLineStart = true;
          continue;
        }
      }

      // Check CommonMark indented code block (4+ columns or tab when not continuing a paragraph or list item)
      if (!inParagraph && !info.hasListMarker && !inListContext && info.indentAfterQuote >= 4) {
        i = nextLineStart;
        atLineStart = true;
        continue;
      }

      // Track paragraph state for indented-code detection on the next line
      const trimmed = info.trimmedAfterContainers;
      if (/^#{1,6}(?:\s|$)/.test(trimmed) || /^(?:[-*_][ \t]*){3,}$/.test(trimmed)) {
        inParagraph = false;
      } else if (!trimmed.startsWith('<ui')) {
        inParagraph = true;
      }

      atLineStart = false;
    }

    const ch = markdown[i];

    if (ch === '\n') {
      i++;
      atLineStart = true;
      continue;
    }

    // 2. CommonMark §2.4 backslash escape (e.g. `\<ui:kpi_card ... />`, `\``, `\$`)
    if (ch === '\\' && i + 1 < markdown.length && ASCII_PUNCTUATION_RE.test(markdown[i + 1])) {
      i += 2;
      continue;
    }

    // 3. Inline code span (`...`) respecting exact CommonMark §6.1 backtick run length
    if (ch === '`') {
      let ticks = 0;
      while (markdown[i + ticks] === '`') ticks++;
      const closeIdx = findInlineCodeClose(markdown, i, ticks);
      if (closeIdx >= 0) {
        i = closeIdx + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    // 4. Display math (`$$...$$`)
    if (ch === '$' && markdown[i + 1] === '$') {
      const closeIdx = markdown.indexOf('$$', i + 2);
      if (closeIdx >= 0) {
        i = closeIdx + 2;
        continue;
      }
      i += 2;
      continue;
    }

    // 5. Declarative UI block start (`<ui` or `<ui:<name>`)
    if (ch === '<') {
      const tagStart = matchUiTagStart(markdown, i);
      // During streaming, also catch a partial `<ui` or `<ui:foo` right at the tail
      const isPartialTailTag = !tagStart && (
        /^<ui(?::[a-z0-9_]*)?$/.test(markdown.slice(i)) ||
        (isStreaming && (markdown.slice(i) === '<u' ||
          (i === markdown.length - 1 && markdown.slice(markdown.lastIndexOf('\n', i - 1) + 1, i).trim() === '')))
      );

      if (isPartialTailTag) {
        flushMarkdown(i);
        const raw = markdown.slice(i);
        segments.push(isStreaming
          ? { kind: 'ui_pending', raw, key: `ui_pending_${uiIndex++}` }
          : { kind: 'ui_invalid', raw, error: 'Incomplete UI tag', key: hashSegmentKey(uiIndex++, raw) });
        mdStart = markdown.length;
        i = markdown.length;
        break;
      }

      if (tagStart) {
        const recovery: { atEof: boolean; boundary?: number } = { atEof: !isStreaming };
        const scanned = scanDeclarativeUiBlock(markdown, i, recovery);
        if (!scanned) {
          flushMarkdown(i);
          const openingRecovery: { interruptedAt?: number } = {};
          const openTag = scanOpeningTagEnd(markdown, i, openingRecovery);
          // Blank lines can belong to a still-streaming quoted or structured
          // value. Do not release its contents as Markdown while incomplete.
          const brokenOpening = !openTag && openingRecovery.interruptedAt !== undefined;

          if (isStreaming && recovery.boundary === undefined && !brokenOpening) {
            const raw = markdown.slice(i);
            const cardPreview = openTag ? cardHeadingPreview(raw, openTag.end - i) : undefined;
            const progressiveChart = openTag && !cardPreview ? progressiveChartPreview(raw, openTag.end - i, false) : undefined;
            const chartPreview = openTag && !cardPreview && !progressiveChart ? chartHeadingPreview(raw, openTag.end - i, true) : undefined;
            segments.push({ kind: 'ui_pending', raw, key: `ui_pending_${uiIndex++}`,
              ...(cardPreview && { cardPreview }), ...(chartPreview && { chartPreview }), ...(progressiveChart && { progressiveChart }) });
            mdStart = markdown.length;
            i = markdown.length;
            break;
          }

          // Keep owned children in the same fallback at EOF. Resume only at
          // a sibling boundary, not at a complete child of an unclosed parent.
          const invalidEnd = recovery.boundary ?? openingRecovery.interruptedAt ??
            (!openTag && !isStreaming ? findDetachedParagraph(markdown, i) : undefined) ?? markdown.length;
          const raw = markdown.slice(i, invalidEnd);
          segments.push({
            kind: 'ui_invalid',
            raw,
            error: `Unclosed <${tagStart}> block`,
            key: hashSegmentKey(uiIndex++, raw),
          });
          mdStart = invalidEnd;
          i = invalidEnd;
          atLineStart = i > 0 && markdown[i - 1] === '\n';
          inParagraph = false;
          continue;
        }

        flushMarkdown(i);
        const raw = markdown.slice(i, scanned.end);
        const parsed = parseDeclarativeUiBlock(raw);
        if (parsed.ok && parsed.chartStreamKey && parsed.document.root.type === 'chart') {
          const key = parsed.chartStreamKey;
          const type = parsed.document.root.chartType;
          const previous = streamedCharts.get(key);
          if (!previous) {
            const revisions = [parsed.document];
            streamedCharts.set(key, { type, revisions });
            segments.push({ kind: 'ui', raw, document: parsed.document, key: 'stream-chart-' + key, chartRevisions: revisions });
          } else if (previous.type === type) {
            previous.revisions.push(parsed.document);
          } else {
            segments.push({ kind: 'ui_invalid', raw, error: 'Chart type changed in a snapshot', key: hashSegmentKey(uiIndex, raw) });
          }
          uiIndex++;
        } else if (parsed.ok) {
          const cardPreview = cardHeadingPreview(raw, scanned.openingEnd - i);
          const progressiveChart = !cardPreview ? progressiveChartPreview(raw, scanned.openingEnd - i, true) : undefined;
          const chartPreview = !cardPreview && !progressiveChart ? chartHeadingPreview(raw, scanned.openingEnd - i) : undefined;
          segments.push({
            kind: 'ui',
            raw,
            document: parsed.document,
            key: hashSegmentKey(uiIndex++, raw),
            ...(cardPreview && { cardPreview }),
            ...(chartPreview && { chartPreview }),
            ...(progressiveChart && { progressiveChart: { title: progressiveChart.title } }),
          });
        } else {
          segments.push({
            kind: 'ui_invalid',
            raw,
            error: parsed.error,
            key: hashSegmentKey(uiIndex++, raw),
          });
        }
        mdStart = scanned.end;
        i = scanned.end;
        atLineStart = i > 0 && markdown[i - 1] === '\n';
        inParagraph = false;
        continue;
      }
    }

    i++;
  }

  flushMarkdown(markdown.length);
  return segments;
}

export type { RichAction };
