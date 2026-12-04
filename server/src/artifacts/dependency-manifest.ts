import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { defaultTreeAdapter, parse as parseHtml, type DefaultTreeAdapterTypes as HtmlTree } from 'parse5';
import {
  detectMimeAndPreviewKind,
  normalizeRelPath,
  readContainedRegularFileNoFollowStable,
} from '../files/workspace.js';
import type { PreviewKind } from '../types.js';
import type { ArtifactDependencyEntry } from './types.js';
import { canonicalJson } from './idempotency-coordinator.js';

const MAX_CSS_RECURSION_DEPTH = 20;

function isRelativeAssetRef(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  if (
    s.startsWith('#') ||
    s.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)
  ) {
    return false;
  }
  return true;
}

function stripQueryAndHash(raw: string): string {
  return raw.split('#')[0].split('?')[0].trim();
}

export function resolveRelativeFrom(baseRelPath: string, rawRef: string): string | null {
  if (!isRelativeAssetRef(rawRef)) return null;
  let clean: string;
  try {
    clean = decodeURIComponent(stripQueryAndHash(rawRef));
  } catch {
    return null;
  }
  if (!clean || /[\\\0]/.test(clean) || path.posix.isAbsolute(clean)) return null;
  const baseDir = path.posix.dirname(baseRelPath);
  const joined = baseDir === '.' ? path.posix.normalize(clean) : path.posix.normalize(path.posix.join(baseDir, clean));
  if (!joined || joined === '.' || joined === '..' || joined.startsWith('../') || path.posix.isAbsolute(joined)) {
    return null;
  }
  try {
    return normalizeRelPath(joined);
  } catch {
    return null;
  }
}

function extractCssUrls(cssText: string): { imports: string[]; urls: string[] } {
  const imports: string[] = [];
  const urls: string[] = [];

  for (const m of cssText.matchAll(
    /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^'")\s]+))\s*\)|"([^"]+)"|'([^']+)')/gi
  )) {
    const val = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
    if (val) imports.push(val);
  }
  for (const m of cssText.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^'")\s]+))\s*\)/gi)) {
    const val = m[1] ?? m[2] ?? m[3];
    if (val) urls.push(val);
  }
  return { imports, urls };
}

function walkHtmlElements(root: HtmlTree.Document, onElement: (el: HtmlTree.Element) => void): void {
  const stack: HtmlTree.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (defaultTreeAdapter.isElementNode(node)) {
      onElement(node);
      if (node.tagName === 'template') {
        const content = defaultTreeAdapter.getTemplateContent(node as HtmlTree.Template);
        if (content) stack.push(content);
      }
    }
    if ('childNodes' in node && Array.isArray(node.childNodes)) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        stack.push(node.childNodes[i]);
      }
    }
  }
}

function getElementText(el: HtmlTree.Element): string {
  let out = '';
  for (const child of el.childNodes) {
    if (defaultTreeAdapter.isTextNode(child)) {
      out += child.value;
    }
  }
  return out;
}

function extractSrcsetUrls(val: string): string[] {
  if (!val) return [];
  const urls: string[] = [];
  const len = val.length;
  let pos = 0;
  const isWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

  while (pos < len) {
    // 1. Skip leading whitespace and commas
    while (pos < len && (isWs(val[pos]) || val[pos] === ',')) pos++;
    if (pos >= len) break;

    // 2. Collect URL token (non-whitespace sequence)
    const start = pos;
    while (pos < len && !isWs(val[pos])) pos++;
    let url = val.slice(start, pos);

    // Per HTML spec: if URL ends with ',', strip trailing commas and move directly to next candidate
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
      if (url && !/^data:/i.test(url)) {
        urls.push(url);
      }
      continue;
    }

    if (url && !/^data:/i.test(url)) {
      urls.push(url);
    }

    // 3. Skip descriptors until next unparenthesized comma
    let inParens = false;
    while (pos < len) {
      const ch = val[pos];
      if (ch === '(') {
        inParens = true;
      } else if (ch === ')') {
        inParens = false;
      } else if (ch === ',' && !inParens) {
        pos++;
        break;
      }
      pos++;
    }
  }
  return urls;
}

function extractHtmlRefs(text: string): string[] {
  const refs: string[] = [];
  const doc = parseHtml(text);
  walkHtmlElements(doc, (el) => {
    const tag = el.tagName.toLowerCase();
    for (const attr of el.attrs) {
      const name = attr.name.toLowerCase();
      const val = attr.value;
      if (!val) continue;
      if (tag === 'link' && name === 'href') {
        refs.push(val);
      } else if (tag === 'script' && name === 'src') {
        refs.push(val);
      } else if ((tag === 'img' || tag === 'source') && name === 'src') {
        refs.push(val);
      } else if ((tag === 'img' || tag === 'source') && name === 'srcset') {
        refs.push(...extractSrcsetUrls(val));
      } else if (tag === 'video' && name === 'poster') {
        refs.push(val);
      } else if (name === 'style') {
        refs.push(...extractCssUrls(val).urls);
      }
    }
    if (tag === 'style') {
      const { imports, urls } = extractCssUrls(getElementText(el));
      refs.push(...imports, ...urls);
    }
  });
  return refs;
}

function extractSvgRefs(text: string): string[] {
  const refs: string[] = [];
  const doc = parseHtml(text);
  walkHtmlElements(doc, (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'image') {
      for (const attr of el.attrs) {
        const name = attr.name.toLowerCase();
        if ((name === 'href' || name === 'xlink:href') && attr.value) {
          refs.push(attr.value);
        }
      }
    } else if (tag === 'style') {
      const { imports, urls } = extractCssUrls(getElementText(el));
      refs.push(...imports, ...urls);
    }
  });
  return refs;
}

function extractMarkdownRefs(text: string): string[] {
  const tree = fromMarkdown(text, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const definitions = new Map<string, string>();
  const imageUrls: string[] = [];
  const imageRefIds: string[] = [];

  const stack: Array<{ type: string; url?: string; identifier?: string; children?: unknown[] }> = [
    tree as unknown as { type: string; children?: unknown[] },
  ];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === 'definition' && typeof node.identifier === 'string' && typeof node.url === 'string') {
      if (!definitions.has(node.identifier)) {
        definitions.set(node.identifier, node.url);
      }
    } else if (node.type === 'image' && typeof node.url === 'string' && node.url) {
      imageUrls.push(node.url);
    } else if (node.type === 'imageReference' && typeof node.identifier === 'string') {
      imageRefIds.push(node.identifier);
    }
    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        if (child && typeof child === 'object') {
          stack.push(child as { type: string; url?: string; identifier?: string; children?: unknown[] });
        }
      }
    }
  }

  for (const id of imageRefIds) {
    const url = definitions.get(id);
    if (url) imageUrls.push(url);
  }
  return imageUrls;
}

function extractRawRefsForText(previewKind: PreviewKind, relPath: string, text: string): string[] {
  const ext = path.extname(relPath).toLowerCase();

  if (previewKind === 'html') {
    return extractHtmlRefs(text);
  }
  if (previewKind === 'markdown') {
    return extractMarkdownRefs(text);
  }
  if (previewKind === 'svg') {
    return extractSvgRefs(text);
  }
  if (ext === '.css') {
    const { imports, urls } = extractCssUrls(text);
    return [...imports, ...urls];
  }
  return [];
}

export interface DependencyScanResult {
  deps: ArtifactDependencyEntry[];
  depBuffers: Map<string, Buffer>;
  manifestHash: string | null;
}

/**
 * Computes relative file dependencies for HTML, CSS (recursive depth 20, cycle-safe), Markdown, and SVG.
 */
export function scanArtifactDependencies(params: {
  rootDir: string;
  relPath: string;
  previewKind: PreviewKind;
  contentBuffer: Buffer;
}): DependencyScanResult {
  const ext = path.extname(params.relPath).toLowerCase();
  const supportsDeps =
    params.previewKind === 'html' ||
    params.previewKind === 'markdown' ||
    params.previewKind === 'svg' ||
    ext === '.css';

  if (!supportsDeps || !fs.existsSync(params.rootDir)) {
    return { deps: [], depBuffers: new Map(), manifestHash: null };
  }

  const rootRelPath = normalizeRelPath(params.relPath);
  const exploredCssMinDepth = new Map<string, number>();
  const activeCssStack = new Set<string>([rootRelPath]);
  const entries = new Map<string, ArtifactDependencyEntry>();
  const depBuffers = new Map<string, Buffer>();

  const visitRefs = (sourceRelPath: string, previewKind: PreviewKind, text: string, cssDepth: number) => {
    const rawRefs = extractRawRefsForText(previewKind, sourceRelPath, text);
    for (const raw of rawRefs) {
      const resolvedRel = resolveRelativeFrom(sourceRelPath, raw);
      if (!resolvedRel) continue;
      if (resolvedRel === rootRelPath) continue;

      if (!entries.has(resolvedRel)) {
        const { mimeType } = detectMimeAndPreviewKind(path.basename(resolvedRel));
        try {
          const read = readContainedRegularFileNoFollowStable(params.rootDir, resolvedRel);
          entries.set(resolvedRel, {
            relPath: resolvedRel,
            status: 'present',
            sha256: read.sha256,
            blobSha256: read.sha256,
            sizeBytes: read.sizeBytes,
            mimeType,
          });
          depBuffers.set(resolvedRel, read.buffer);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            entries.set(resolvedRel, {
              relPath: resolvedRel,
              status: 'missing',
              sha256: null,
              blobSha256: null,
              sizeBytes: 0,
              mimeType,
            });
          } else {
            throw err;
          }
        }
      }

      // Recurse into CSS up to depth 20 with cycle guard, tracking minimum explored depth separately from registration
      if (
        path.extname(resolvedRel).toLowerCase() === '.css' &&
        cssDepth < MAX_CSS_RECURSION_DEPTH &&
        !activeCssStack.has(resolvedRel)
      ) {
        const cssBuf = depBuffers.get(resolvedRel);
        const prevDepth = exploredCssMinDepth.get(resolvedRel);
        if (cssBuf && (prevDepth === undefined || cssDepth < prevDepth)) {
          exploredCssMinDepth.set(resolvedRel, cssDepth);
          activeCssStack.add(resolvedRel);
          try {
            visitRefs(resolvedRel, 'code', cssBuf.toString('utf8'), cssDepth + 1);
          } finally {
            activeCssStack.delete(resolvedRel);
          }
        }
      }
    }
  };

  visitRefs(rootRelPath, params.previewKind, params.contentBuffer.toString('utf8'), 0);

  if (entries.size === 0) {
    return { deps: [], depBuffers, manifestHash: null };
  }

  const sortedDeps = [...entries.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));
  const manifestHash = crypto
    .createHash('sha256')
    .update(
      canonicalJson(
        sortedDeps.map((d) => ({
          relPath: d.relPath,
          status: d.status,
          sha256: d.sha256,
        }))
      )
    )
    .digest('hex');

  return { deps: sortedDeps, depBuffers, manifestHash };
}
