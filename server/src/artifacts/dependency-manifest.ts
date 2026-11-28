import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  detectMimeAndPreviewKind,
  normalizeRelPath,
  readContainedRegularFileNoFollowStable,
} from '../files/workspace.js';
import type { PreviewKind } from '../types.js';
import type { ArtifactDependencyEntry } from './types.js';
import { canonicalJson } from './idempotency-coordinator.js';

const MAX_CSS_RECURSION_DEPTH = 5;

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

function resolveRelativeFrom(baseRelPath: string, rawRef: string): string | null {
  if (!isRelativeAssetRef(rawRef)) return null;
  let clean: string;
  try {
    clean = decodeURIComponent(stripQueryAndHash(rawRef));
  } catch {
    return null;
  }
  if (!clean || /[\\\0]/.test(clean)) return null;
  const baseDir = path.posix.dirname(baseRelPath);
  const joined = baseDir === '.' ? clean : path.posix.join(baseDir, clean);
  if (joined.startsWith('..') || path.posix.isAbsolute(joined)) return null;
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

function normalizeMarkdownRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function extractRawRefsForText(previewKind: PreviewKind, relPath: string, text: string): string[] {
  const refs: string[] = [];
  const ext = path.extname(relPath).toLowerCase();

  if (previewKind === 'html') {
    for (const m of text.matchAll(
      /<(?:link|script|img|source)\b[^>]*\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi
    )) {
      const val = m[1] ?? m[2] ?? m[3];
      if (val) refs.push(val);
    }
    for (const m of text.matchAll(
      /<(?:img|source)\b[^>]*\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi
    )) {
      const val = m[1] ?? m[2] ?? m[3] ?? '';
      if (val && !val.includes('data:')) {
        refs.push(...val.split(',').map((candidate) => candidate.trim().split(/\s+/)[0]).filter(Boolean));
      }
    }
    for (const m of text.matchAll(/\sstyle\s*=\s*(["'])(.*?)\1/gi)) {
      refs.push(...extractCssUrls(m[2]).urls);
    }
    for (const m of text.matchAll(
      /<video\b[^>]*\bposter\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi
    )) {
      const val = m[1] ?? m[2] ?? m[3];
      if (val) refs.push(val);
    }
    for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      const { imports, urls } = extractCssUrls(m[1]);
      refs.push(...imports, ...urls);
    }
  } else if (previewKind === 'markdown') {
    // Inline images: ![alt](url "title") or ![alt](<url>)
    for (const m of text.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g)) {
      const val = m[1] ?? m[2];
      if (val) refs.push(val);
    }
    // Reference-style image definitions: [label]: url "title"
    const refDefs = new Map<string, string>();
    for (const m of text.matchAll(
      /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(?:<([^>]+)>|([^\s]+))(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/gm
    )) {
      const label = normalizeMarkdownRefLabel(m[1]);
      const dest = m[2] ?? m[3];
      if (label && dest && !refDefs.has(label)) {
        refDefs.set(label, dest);
      }
    }
    if (refDefs.size > 0) {
      // Full & collapsed reference images: ![alt][label] and ![label][]
      for (const m of text.matchAll(/!\[([^\]]*)\]\[([^\]]*)\]/g)) {
        const rawLabel = m[2].trim() ? m[2] : m[1];
        const dest = refDefs.get(normalizeMarkdownRefLabel(rawLabel));
        if (dest) refs.push(dest);
      }
      // Shortcut reference images: ![label] (not followed by ( or [)
      for (const m of text.matchAll(/!\[([^\]]+)\](?![([])/g)) {
        const dest = refDefs.get(normalizeMarkdownRefLabel(m[1]));
        if (dest) refs.push(dest);
      }
    }
  } else if (previewKind === 'svg') {
    for (const m of text.matchAll(
      /<image\b[^>]*\b(?:xlink:href|href)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi
    )) {
      const val = m[1] ?? m[2] ?? m[3];
      if (val) refs.push(val);
    }
    for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      const { imports, urls } = extractCssUrls(m[1]);
      refs.push(...imports, ...urls);
    }
  } else if (ext === '.css') {
    const { imports, urls } = extractCssUrls(text);
    refs.push(...imports, ...urls);
  }
  return refs;
}

export interface DependencyScanResult {
  deps: ArtifactDependencyEntry[];
  depBuffers: Map<string, Buffer>;
  manifestHash: string | null;
}

/**
 * Computes relative file dependencies for HTML, CSS (recursive depth 5, cycle-safe), Markdown, and SVG.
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
          const read = readContainedRegularFileNoFollowStable(params.rootDir, resolvedRel, {
            maxBytes: 25 * 1024 * 1024,
          });
          entries.set(resolvedRel, {
            relPath: resolvedRel,
            status: 'present',
            sha256: read.sha256,
            blobSha256: read.sha256,
            sizeBytes: read.sizeBytes,
            mimeType,
          });
          depBuffers.set(resolvedRel, read.buffer);
        } catch {
          entries.set(resolvedRel, {
            relPath: resolvedRel,
            status: 'missing',
            sha256: null,
            blobSha256: null,
            sizeBytes: 0,
            mimeType,
          });
        }
      }

      // Recurse into CSS up to depth 5 with cycle guard, tracking minimum explored depth separately from registration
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
