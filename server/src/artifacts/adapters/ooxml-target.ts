import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { SaxesParser } from 'saxes';
import { ArtifactError } from '../errors.js';
import type { AdapterOperation } from '../types.js';
import { validateXmlWellFormedness, type XmlParsedElement } from './xml-validator.js';

const PRESENTATION = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SPREADSHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
// The same archive expansion envelope as the document runtime (§4.2).
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const MAX_PACKAGE_ENTRIES = 2_000;
const MAX_COMPRESSION_RATIO = 100;
// Retain the dense fingerprint for ranges that existing selectors could capture.
const LEGACY_DENSE_RANGE_CELLS = 50_000;

function invalidPackage(): never {
  throw new ArtifactError('INVALID_OFFICE_PACKAGE', '文書の構造を読み取れません。', 422);
}

function readParts(bytes: Buffer, names: ReadonlySet<string> | null, maxBytes = MAX_PACKAGE_BYTES, declared = new Set<string>()) {
  try {
    if (bytes.length < 22) invalidPackage();
    let remaining = maxBytes;
    return unzipSync(bytes, { filter: entry => {
      const { name, originalSize, size } = entry;
      if (declared.size >= MAX_PACKAGE_ENTRIES || declared.has(name) ||
          !name || /[\\:\0]/.test(name) || name.replace(/\/$/, '').split('/').some(segment => !segment || segment === '.' || segment === '..') ||
          !Number.isSafeInteger(originalSize) || originalSize < 0 ||
          !Number.isSafeInteger(size) || size < 0 || originalSize > Math.max(1, size) * MAX_COMPRESSION_RATIO ||
          (entry.compression === 0 && originalSize !== size)) invalidPackage();
      declared.add(name);
      remaining -= originalSize;
      if (remaining < 0) invalidPackage();
      return names === null || names.has(name);
    } });
  } catch { return invalidPackage(); }
}

// OPC ZIP member names retain percent-encoded URI path segments. Check both
// spellings for unsafe traversal, using the actual member names to resolve
// legacy archives with decoded names without silently changing a URI.
function resolveRelationship(fromPart: string, target: string, names: ReadonlySet<string>) {
  const raw = target.split('#', 1)[0];
  if (!raw || /[?:\x00-\x1f]/.test(raw) || /%2f|%5c/i.test(raw) || raw.startsWith('//')) return invalidPackage();
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { return invalidPackage(); }
  const normalize = (value: string) => {
    if (!value || /[\\:\x00-\x1f]/.test(value)) return invalidPackage();
    const dest = posix.normalize(value.startsWith('/') ? value.replace(/^\/+/, '') : posix.join(posix.dirname(fromPart), value));
    if (dest === '.' || dest === '..' || dest.startsWith('../')) return invalidPackage();
    return dest;
  };
  const exact = normalize(raw), legacy = normalize(decoded);
  if (exact !== legacy && names.has(exact) && names.has(legacy)) return invalidPackage();
  const resolved = !names.has(exact) && names.has(legacy) ? legacy : exact;
  if (!names.has(resolved)) return invalidPackage();
  return resolved;
}

function xml(data: Uint8Array | undefined, namespace: string, root: string) {
  if (!data) return invalidPackage();
  const source = new TextDecoder('utf-8', { fatal: true }).decode(data);
  const parsed = validateXmlWellFormedness(source, true);
  if (parsed.status !== 'passed' || parsed.root?.name !== root || parsed.root.namespace !== namespace) return invalidPackage();
  return { source, elements: parsed.elements };
}

function child(elements: XmlParsedElement[], parent: number, namespace: string, name: string) {
  return elements.find(element => element.parentIndex === parent && element.namespace === namespace && element.name === name);
}
function snippet(source: string, element: XmlParsedElement) {
  return source.slice(element.start, element.end);
}
function digest(...parts: (string | Uint8Array)[]) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(String(typeof part === 'string' ? Buffer.byteLength(part) : part.length)).update(':').update(part);
  return hash.digest('hex');
}
function decodeXmlText(text: string) {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, token: string) =>
    token[0] === '#' ? String.fromCodePoint(token[1] === 'x' ? parseInt(token.slice(2), 16) : Number(token.slice(1))) : entities[token]);
}
function inside(element: XmlParsedElement, container: XmlParsedElement) {
  return element.start > container.start && element.end < container.end;
}
function textOf(source: string, elements: XmlParsedElement[], element: XmlParsedElement, namespace: string) {
  return elements.filter(part => part.name === 't' && part.namespace === namespace && inside(part, element))
    .map(part => decodeXmlText(source.slice(part.openEnd, part.closeStart))).join('');
}

export function readPptxTargets(bytes: Buffer) {
  const name = 'ppt/presentation.xml', relationName = 'ppt/_rels/presentation.xml.rels';
  const names = new Set<string>();
  const parts = readParts(bytes, new Set([name, relationName]), MAX_PACKAGE_BYTES, names);
  const presentation = xml(parts[name], PRESENTATION, 'presentation');
  const relationships = xml(parts[relationName], PACKAGE_REL, 'Relationships');
  const slidePaths = new Map(relationships.elements.filter(element =>
    element.name === 'Relationship' && element.attrs.Type === OFFICE_REL + '/slide' && element.attrs.TargetMode !== 'External'
  ).map(element => [element.attrs.Id, resolveRelationship(name, element.attrs.Target ?? '', names)]));
  const size = child(presentation.elements, 0, PRESENTATION, 'sldSz');
  const slideSize = size ? { widthPt: Number(size.attrs.cx) / 12700, heightPt: Number(size.attrs.cy) / 12700 } : undefined;
  const slideList = child(presentation.elements, 0, PRESENTATION, 'sldIdLst');
  const slides = slideList ? presentation.elements.filter(element =>
    element.parentIndex === presentation.elements.indexOf(slideList) && element.namespace === PRESENTATION && element.name === 'sldId'
  ).flatMap(element => {
    const relationshipId = Object.keys(element.attrs).find(key => key.endsWith(':id'));
    const part = relationshipId && slidePaths.get(element.attrs[relationshipId]);
    return part && /^ppt\/slides\/[^/]+\.xml$/.test(part) ? [{ id: element.attrs.id, part }] : [];
  }) : [];
  if (new Set(slides.map(slide => slide.id)).size !== slides.length) return invalidPackage();
  return { format: 'pptx', slideSize, slides };
}

function relationshipsPath(part: string) {
  return posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
}

function hashPptxDependencies(bytes: Buffer, slidePart: string, slideRelation: Uint8Array | undefined) {
  const hash = createHash('sha256');
  const presentationPart = 'ppt/presentation.xml';
  const names = new Set<string>();
  const seen = new Set([slidePart, presentationPart]);
  const pending: string[] = [];
  const visitRelationships = (part: string, relationships: Uint8Array | undefined) => {
    if (!relationships) return;
    hash.update(digest(part, relationships));
    const entries = xml(relationships, PACKAGE_REL, 'Relationships').elements;
    const ids = new Set<string>();
    for (const entry of entries) {
      if (entry.namespace !== PACKAGE_REL || entry.name !== 'Relationship') continue;
      const { Id, Target, TargetMode, Type } = entry.attrs;
      if (!Id || ids.has(Id) || !Target || !Type) invalidPackage();
      ids.add(Id);
      const kind = Type.split('/').at(-1);
      if (part === presentationPart && kind !== 'tableStyles' && kind !== 'font' && kind !== 'theme') continue;
      if (kind === 'notesSlide' || kind === 'comments' ||
          (kind === 'slideLayout' && part.startsWith('ppt/slideMasters/'))) continue;
      if (TargetMode === 'External') {
        // Hyperlink destinations do not supply slide content. Linked media can change outside the package.
        if (kind !== 'hyperlink') invalidPackage();
        continue;
      }
      const resolved = resolveRelationship(part, Target, names);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        pending.push(resolved);
      }
    }
  };
  const presentationRelation = relationshipsPath(presentationPart);
  const presentationParts = readParts(bytes, new Set([presentationPart, presentationRelation]), MAX_PACKAGE_BYTES, names);
  const presentation = xml(presentationParts[presentationPart], PRESENTATION, 'presentation');
  for (const entry of presentation.elements) {
    if (entry.parentIndex !== 0 || ['sldIdLst', 'sldMasterIdLst', 'notesMasterIdLst', 'handoutMasterIdLst'].includes(entry.name)) continue;
    hash.update(digest(snippet(presentation.source, entry)));
  }
  visitRelationships(presentationPart, presentationParts[presentationRelation]);
  visitRelationships(slidePart, slideRelation);
  while (pending.length) {
    const part = pending.pop()!;
    const relation = relationshipsPath(part);
    const parts = readParts(bytes, new Set([part, relation]));
    if (!Object.hasOwn(parts, part)) invalidPackage();
    hash.update(digest(part, parts[part]));
    visitRelationships(part, parts[relation]);
  }
  return hash.digest('hex');
}

export function readPptxSlideTargets(bytes: Buffer, part: string) {
  const slide = readPptxTargets(bytes).slides.find(slide => slide.part === part);
  if (!slide) throw new ArtifactError('INVALID_TARGET', 'スライドが見つかりません。', 422);
  const relation = relationshipsPath(part);
  const names = new Set<string>();
  const parts = readParts(bytes, new Set([part, relation]), MAX_PACKAGE_BYTES, names);
  const { source, elements } = xml(parts[part], PRESENTATION, 'sld');
  const common = child(elements, 0, PRESENTATION, 'cSld');
  const tree = common && child(elements, elements.indexOf(common), PRESENTATION, 'spTree');
  if (!tree) return invalidPackage();
  const relationshipsHash = hashPptxDependencies(bytes, part, parts[relation]);
  // The slide also supplies inherited color mappings, background and the other
  // shapes that can clip, connect to or overlap the selected element.
  const slideHash = digest(source, relationshipsHash);
  interface XfrmData {
    x?: number;
    y?: number;
    cx?: number;
    cy?: number;
    rotDeg?: number;
    flipH?: boolean;
    flipV?: boolean;
    ch?: { x: number; y: number; cx: number; cy: number };
  }

  type Affine2D = readonly [number, number, number, number, number, number];
  const IDENTITY: Affine2D = [1, 0, 0, 1, 0, 0];
  const mulAffine = (m1: Affine2D, m2: Affine2D): Affine2D => [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
  const applyAffine = (m: Affine2D, x: number, y: number): [number, number] => [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ];
  const translateAffine = (tx: number, ty: number): Affine2D => [1, 0, 0, 1, tx, ty];
  const scaleAffine = (sx: number, sy: number): Affine2D => [sx, 0, 0, sy, 0, 0];
  const rotateAffine = (deg: number): Affine2D => {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return [cos, sin, -sin, cos, 0, 0];
  };
  const boxAffine = (x: number, y: number, cx: number, cy: number, rotDeg = 0, flipH = false, flipV = false): Affine2D => {
    let m = translateAffine(x + cx / 2, y + cy / 2);
    if (rotDeg) m = mulAffine(m, rotateAffine(rotDeg));
    if (flipH || flipV) m = mulAffine(m, scaleAffine(flipH ? -1 : 1, flipV ? -1 : 1));
    return mulAffine(m, translateAffine(-cx / 2, -cy / 2));
  };

  const parseXfrmFrom = (
    els: ReturnType<typeof xml>['elements'],
    xfrmEl: ReturnType<typeof xml>['elements'][number] | undefined
  ): XfrmData | null => {
    if (!xfrmEl) return null;
    const xfrmIdx = els.indexOf(xfrmEl);
    const off = child(els, xfrmIdx, DRAWING, 'off');
    const ext = child(els, xfrmIdx, DRAWING, 'ext');
    const out: XfrmData = {};
    if (off) {
      const x = Number(off.attrs.x);
      const y = Number(off.attrs.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        out.x = x;
        out.y = y;
      }
    }
    if (ext) {
      const cx = Number(ext.attrs.cx);
      const cy = Number(ext.attrs.cy);
      if (Number.isFinite(cx) && Number.isFinite(cy) && cx >= 0 && cy >= 0 && (cx > 0 || cy > 0)) {
        out.cx = cx;
        out.cy = cy;
      }
    }
    if (xfrmEl.attrs.rot !== undefined) {
      const rot = Number(xfrmEl.attrs.rot);
      if (Number.isFinite(rot)) out.rotDeg = rot / 60000;
    }
    if (xfrmEl.attrs.flipH !== undefined) {
      out.flipH = xfrmEl.attrs.flipH === '1' || xfrmEl.attrs.flipH === 'true';
    }
    if (xfrmEl.attrs.flipV !== undefined) {
      out.flipV = xfrmEl.attrs.flipV === '1' || xfrmEl.attrs.flipV === 'true';
    }
    const chOff = child(els, xfrmIdx, DRAWING, 'chOff');
    const chExt = child(els, xfrmIdx, DRAWING, 'chExt');
    if (chOff && chExt) {
      const chX = Number(chOff.attrs.x);
      const chY = Number(chOff.attrs.y);
      const chCx = Number(chExt.attrs.cx);
      const chCy = Number(chExt.attrs.cy);
      if ([chX, chY, chCx, chCy].every(Number.isFinite) && chCx >= 0 && chCy >= 0 && (chCx > 0 || chCy > 0)) {
        out.ch = { x: chX, y: chY, cx: chCx, cy: chCy };
      }
    }
    return out;
  };

  const readShapeOwnXfrm = (
    els: ReturnType<typeof xml>['elements'],
    el: ReturnType<typeof xml>['elements'][number],
    idx: number
  ): XfrmData | null => {
    const ownXfrmEl =
      el.name === 'graphicFrame'
        ? child(els, idx, PRESENTATION, 'xfrm')
        : (() => {
            const container = child(els, idx, PRESENTATION, el.name === 'grpSp' ? 'grpSpPr' : 'spPr');
            return container ? child(els, els.indexOf(container), DRAWING, 'xfrm') : undefined;
          })();
    return parseXfrmFrom(els, ownXfrmEl);
  };

  const readPlaceholderKey = (
    els: ReturnType<typeof xml>['elements'],
    idx: number
  ): { type?: string; idx?: string } | null => {
    const nvPr = els.find(
      (n) =>
        n.name === 'nvPr' &&
        n.namespace === PRESENTATION &&
        n.parentIndex !== null &&
        els[n.parentIndex].parentIndex === idx
    );
    if (!nvPr) return null;
    const ph = child(els, els.indexOf(nvPr), PRESENTATION, 'ph');
    if (!ph) return null;
    return { type: ph.attrs.type, idx: ph.attrs.idx };
  };

  const resolveRelTargetBySuffix = (fromPart: string, relBytes: Uint8Array | undefined, typeSuffix: string): string | null => {
    if (!relBytes) return null;
    try {
      const relEls = xml(relBytes, PACKAGE_REL, 'Relationships').elements;
      const rel = relEls.find(
        (r) =>
          r.namespace === PACKAGE_REL &&
          r.name === 'Relationship' &&
          r.attrs.TargetMode !== 'External' &&
          r.attrs.Type?.endsWith(typeSuffix) &&
          r.attrs.Target
      );
      if (!rel?.attrs.Target) return null;
      return resolveRelationship(fromPart, rel.attrs.Target, names);
    } catch {
      return null;
    }
  };

  const collectPlaceholderXfrms = (partPath: string | null): Array<{ type?: string; idx?: string; xfrm: XfrmData }> => {
    if (!partPath) return [];
    const partMap = readParts(bytes, new Set([partPath]));
    const partBytes = partMap[partPath];
    if (!partBytes) return [];
    try {
      const { elements: pEls } = xml(partBytes, PRESENTATION, partPath.includes('slideMaster') ? 'sldMaster' : 'sldLayout');
      const pCommon = child(pEls, 0, PRESENTATION, 'cSld');
      const pTree = pCommon && child(pEls, pEls.indexOf(pCommon), PRESENTATION, 'spTree');
      if (!pTree) return [];
      const found: Array<{ type?: string; idx?: string; xfrm: XfrmData }> = [];
      for (let i = 0; i < pEls.length; i++) {
        const el = pEls[i];
        if (el.namespace !== PRESENTATION || !['sp', 'pic', 'graphicFrame'].includes(el.name) || !inside(el, pTree)) continue;
        const ph = readPlaceholderKey(pEls, i);
        if (!ph) continue;
        const xfrm = readShapeOwnXfrm(pEls, el, i);
        if (xfrm) found.push({ ...ph, xfrm });
      }
      return found;
    } catch {
      return [];
    }
  };

  const layoutPart = resolveRelTargetBySuffix(part, parts[relation], '/slideLayout');
  const layoutRelBytes = layoutPart ? readParts(bytes, new Set([relationshipsPath(layoutPart)]))[relationshipsPath(layoutPart)] : undefined;
  const masterPart = layoutPart ? resolveRelTargetBySuffix(layoutPart, layoutRelBytes, '/slideMaster') : null;
  const layoutPlaceholders = collectPlaceholderXfrms(layoutPart);
  const masterPlaceholders = collectPlaceholderXfrms(masterPart);

  const matchPlaceholder = (
    list: Array<{ type?: string; idx?: string; xfrm: XfrmData }>,
    ph: { type?: string; idx?: string },
    allowMasterTypeFallback: boolean
  ): XfrmData | null => {
    if (ph.idx !== undefined) {
      const byIdx = list.find((item) => item.idx === ph.idx);
      if (byIdx) return byIdx.xfrm;
    }
    const effectiveType = ph.type ?? 'obj';
    const byType = list.find((item) => (item.type ?? 'obj') === effectiveType);
    if (byType) return byType.xfrm;
    if (allowMasterTypeFallback) {
      if (effectiveType === 'ctrTitle') {
        const title = list.find((item) => item.type === 'title');
        if (title) return title.xfrm;
      }
      if (effectiveType === 'obj' || effectiveType === 'subTitle') {
        const body = list.find((item) => item.type === 'body');
        if (body) return body.xfrm;
      }
    }
    return null;
  };

  const mergeXfrm = (primary: XfrmData | null, fallback: XfrmData | null): XfrmData | null => {
    if (!primary && !fallback) return null;
    return {
      x: primary?.x ?? fallback?.x,
      y: primary?.y ?? fallback?.y,
      cx: primary?.cx ?? fallback?.cx,
      cy: primary?.cy ?? fallback?.cy,
      rotDeg: primary?.rotDeg ?? fallback?.rotDeg,
      flipH: primary?.flipH ?? fallback?.flipH,
      flipV: primary?.flipV ?? fallback?.flipV,
      ch: primary?.ch ?? fallback?.ch,
    };
  };

  const shapeTypes = new Set(['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp']);
  const shapes = elements.flatMap((element, index) => {
    if (!shapeTypes.has(element.name) || element.namespace !== PRESENTATION || !inside(element, tree)) return [];
    const props = elements.find(prop => prop.name === 'cNvPr' && prop.namespace === PRESENTATION &&
      prop.parentIndex !== null && elements[prop.parentIndex].parentIndex === index);
    if (!props?.attrs.id) return [];
    const groups: string[] = [], geometry: string[] = [];
    const groupXfrms: XfrmData[] = [];
    for (let parent = element.parentIndex; parent !== null; parent = elements[parent].parentIndex) {
      if (elements[parent].name !== 'grpSp') continue;
      const groupProperties = child(elements, parent, PRESENTATION, 'nvGrpSpPr');
      const id = groupProperties && child(elements, elements.indexOf(groupProperties), PRESENTATION, 'cNvPr')?.attrs.id;
      if (id) groups.unshift(id);
      const groupGeometry = child(elements, parent, PRESENTATION, 'grpSpPr');
      if (groupGeometry) {
        geometry.unshift(snippet(source, groupGeometry));
        const gXfrm = parseXfrmFrom(elements, child(elements, elements.indexOf(groupGeometry), DRAWING, 'xfrm'));
        if (gXfrm) groupXfrms.unshift(gXfrm); // outermost -> innermost
      }
    }

    let resolvedXfrm = readShapeOwnXfrm(elements, element, index);
    if (
      !resolvedXfrm ||
      resolvedXfrm.x === undefined ||
      resolvedXfrm.y === undefined ||
      resolvedXfrm.cx === undefined ||
      resolvedXfrm.cy === undefined
    ) {
      const ph = readPlaceholderKey(elements, index);
      if (ph) {
        resolvedXfrm = mergeXfrm(resolvedXfrm, matchPlaceholder(layoutPlaceholders, ph, false));
        resolvedXfrm = mergeXfrm(resolvedXfrm, matchPlaceholder(masterPlaceholders, ph, true));
      }
    }

    let boundsPt: { x: number; y: number; width: number; height: number } | undefined;
    if (
      resolvedXfrm &&
      resolvedXfrm.x !== undefined &&
      resolvedXfrm.y !== undefined &&
      resolvedXfrm.cx !== undefined &&
      resolvedXfrm.cy !== undefined
    ) {
      let matrix: Affine2D = IDENTITY;
      for (const gx of groupXfrms) {
        if (gx.x !== undefined && gx.y !== undefined && gx.cx !== undefined && gx.cy !== undefined && gx.ch) {
          let gm = boxAffine(gx.x, gx.y, gx.cx, gx.cy, gx.rotDeg ?? 0, gx.flipH ?? false, gx.flipV ?? false);
          const sx = gx.ch.cx > 0 ? gx.cx / gx.ch.cx : 1;
          const sy = gx.ch.cy > 0 ? gx.cy / gx.ch.cy : 1;
          gm = mulAffine(gm, scaleAffine(sx, sy));
          gm = mulAffine(gm, translateAffine(-gx.ch.x, -gx.ch.y));
          matrix = mulAffine(matrix, gm);
        }
      }
      matrix = mulAffine(
        matrix,
        boxAffine(
          resolvedXfrm.x,
          resolvedXfrm.y,
          resolvedXfrm.cx,
          resolvedXfrm.cy,
          resolvedXfrm.rotDeg ?? 0,
          resolvedXfrm.flipH ?? false,
          resolvedXfrm.flipV ?? false
        )
      );
      const corners: Array<[number, number]> = [
        applyAffine(matrix, 0, 0),
        applyAffine(matrix, resolvedXfrm.cx, 0),
        applyAffine(matrix, resolvedXfrm.cx, resolvedXfrm.cy),
        applyAffine(matrix, 0, resolvedXfrm.cy),
      ];
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const snapZero = (n: number) => (Math.abs(n) < 1e-9 ? 0 : n);
      const wPt = snapZero((maxX - minX) / 12700);
      const hPt = snapZero((maxY - minY) / 12700);
      if ([minX, minY, wPt, hPt].every(Number.isFinite) && wPt >= 0 && hPt >= 0 && (wPt > 0 || hPt > 0)) {
        boundsPt = { x: snapZero(minX / 12700), y: snapZero(minY / 12700), width: wPt, height: hPt };
      }
    }
    return [{
      id: props.attrs.id,
      name: props.attrs.name || props.attrs.id,
      type: element.name,
      groupPath: groups,
      text: textOf(source, elements, element, DRAWING),
      fingerprint: digest(snippet(source, element), ...geometry, slideHash),
      ...(boundsPt ? { boundsPt } : {}),
    }];
  });
  return { slideId: slide.id, shapes, slideHash };
}

function docxRelationshipFingerprints(bytes: Buffer, documentPart: string, relations?: Uint8Array) {
  const names = new Set<string>();
  readParts(bytes, new Set(), MAX_PACKAGE_BYTES, names);
  const cache = new Map<string, string>();
  const active = new Set<string>();
  const entries = (data?: Uint8Array) => {
    const byId = new Map<string, Record<string, string>>();
    if (!data) return byId;
    for (const element of xml(data, PACKAGE_REL, 'Relationships').elements) {
      if (element.namespace !== PACKAGE_REL || element.name !== 'Relationship') continue;
      const { Id, Target, Type, TargetMode } = element.attrs;
      if (!Id || byId.has(Id) || !Target || !Type ||
          (TargetMode !== undefined && TargetMode !== 'Internal' && TargetMode !== 'External')) invalidPackage();
      byId.set(Id, element.attrs);
    }
    return byId;
  };
  const hashRelation = (from: string, relation: Record<string, string>): string => {
    const { Target, Type, TargetMode } = relation;
    if (TargetMode === 'External') {
      // Hyperlinks contribute their recorded destinations. Linked media cannot
      // be verified from package bytes and must be selected again.
      if (!Type.endsWith('/hyperlink')) invalidPackage();
      return digest(Type, TargetMode, Target);
    }
    const part = resolveRelationship(from, Target, names);
    return digest(Type, Target, hashPart(part));
  };
  const hashPart = (part: string): string => {
    const cached = cache.get(part);
    if (cached) return cached;
    if (active.has(part) || active.size >= 32) return invalidPackage();
    active.add(part);
    try {
      const relationPath = relationshipsPath(part);
      const parts = readParts(bytes, new Set([part, relationPath]));
      if (!parts[part]) invalidPackage();
      const nested = [...entries(parts[relationPath])].sort(([a], [b]) => a.localeCompare(b));
      const hash = digest(part, parts[part], ...nested.flatMap(([id, relation]) => [id, hashRelation(part, relation)]));
      cache.set(part, hash);
      return hash;
    } finally {
      active.delete(part);
    }
  };
  const documentRelations = entries(relations);
  const implicit = new Set(['styles', 'numbering', 'theme', 'fontTable', 'settings']);
  const shared = [...documentRelations.values()]
    .filter(relation => implicit.has(relation.Type.split('/').at(-1)!))
    .map(relation => hashRelation(documentPart, relation)).sort();
  return (ids: Set<string>) => [...shared, ...[...ids].sort().flatMap(id => {
    const relation = documentRelations.get(id);
    if (!relation) return invalidPackage();
    return [id, hashRelation(documentPart, relation)];
  })];
}

export interface DocxParagraphTargetInfo {
  blockIndex: number;
  paraId?: string;
  fingerprint: string;
  contextBeforeHash: string;
  contextAfterHash: string;
  occurrenceIndex: number;
  duplicateCount: number;
  text: string;
}

export function readDocxAllParagraphTargets(bytes: Buffer, window?: { start: number; count: number }): {
  totalBlocks: number;
  blocks: Array<{ blockIndex: number; type: string; text: string }>;
  paragraphs: DocxParagraphTargetInfo[];
  byBlockIndex: Map<number, DocxParagraphTargetInfo>;
} {
  const name = 'word/document.xml';
  const relationPath = relationshipsPath(name);
  const parts = readParts(bytes, new Set([name, relationPath]));
  const data = parts[name];
  const dependencies = docxRelationshipFingerprints(bytes, name, parts[relationPath]);
  if (!data) return invalidPackage();
  const source = new TextDecoder('utf-8', { fatal: true }).decode(data);
  const parser = new SaxesParser({ xmlns: true });
  const blockFingerprints: string[] = [];
  const blocks: Array<{ blockIndex: number; type: string; text: string }> = [];
  let block: (typeof blocks)[number] | undefined;
  const rawParagraphs: Array<{ blockIndex: number; paraId?: string; fingerprint: string; text: string }> = [];
  const counts = new Map<string, number>();
  let depth = 0;
  let bodyDepth = -1;
  let foundBody = false;
  let tagStart = 0;
  let blockStart = 0;
  const relationshipIds = new Set<string>();
  let paragraph: { paraId?: string; text: string } | undefined;
  let textDepth = -1;
  parser.on('error', invalidPackage);
  parser.on('doctype', invalidPackage);
  parser.on('opentagstart', () => { tagStart = source.lastIndexOf('<', parser.position - 1); });
  parser.on('opentag', tag => {
    depth++;
    if (depth === 1 && (tag.local !== 'document' || tag.uri !== WORD)) invalidPackage();
    if (depth === 2 && tag.local === 'body' && tag.uri === WORD) {
      if (foundBody) invalidPackage();
      foundBody = true;
      bodyDepth = depth;
    } else if (bodyDepth !== -1 && depth === bodyDepth + 1) {
      blockStart = tagStart;
      relationshipIds.clear();
      if (window && blockFingerprints.length >= window.start && blockFingerprints.length < window.start + window.count) {
        block = { blockIndex: blockFingerprints.length, type: tag.local, text: '' };
      }
      if (tag.local === 'p' && tag.uri === WORD) {
        paragraph = {
          paraId: Object.values(tag.attributes).find(attr =>
            attr.local === 'paraId' && attr.uri === 'http://schemas.microsoft.com/office/word/2010/wordml')?.value,
          text: '',
        };
      }
    }
    if (bodyDepth !== -1 && depth > bodyDepth) {
      for (const attribute of Object.values(tag.attributes)) {
        if (attribute.uri === OFFICE_REL) relationshipIds.add(attribute.value);
      }
    }
    if ((paragraph || block) && tag.local === 't' && tag.uri === WORD) textDepth = depth;
  });
  function appendText(text: string) {
    if (textDepth === -1) return;
    if (paragraph) paragraph.text += text;
    if (block) block.text += text;
  }
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.on('closetag', () => {
    if (depth === textDepth) textDepth = -1;
    if (bodyDepth !== -1 && depth === bodyDepth + 1) {
      const blockXml = source.slice(blockStart, parser.position);
      let fingerprint: string | undefined;
      try {
        fingerprint = digest(blockXml, ...dependencies(relationshipIds));
      } catch (error) {
        if (!(error instanceof ArtifactError) && !(error instanceof URIError)) throw error;
      }
      if (paragraph && fingerprint) {
        counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1);
        rawParagraphs.push({ ...paragraph, blockIndex: blockFingerprints.length, fingerprint });
      }
      paragraph = undefined;
      if (block) {
        blocks.push(block);
        block = undefined;
      }
      blockFingerprints.push(fingerprint ?? digest('unresolved-relationship', blockXml));
    }
    if (depth === bodyDepth) bodyDepth = -1;
    depth--;
  });
  parser.write(source).close();
  if (!foundBody) invalidPackage();

  const seen = new Map<string, number>();
  const paragraphs: DocxParagraphTargetInfo[] = [];
  const byBlockIndex = new Map<number, DocxParagraphTargetInfo>();
  for (const item of rawParagraphs) {
    const occ = seen.get(item.fingerprint) ?? 0;
    seen.set(item.fingerprint, occ + 1);
    const i = item.blockIndex;
    const beforeSlice = blockFingerprints.slice(Math.max(0, i - 2), i);
    const afterSlice = blockFingerprints.slice(i + 1, Math.min(blockFingerprints.length, i + 3));
    const entry: DocxParagraphTargetInfo = {
      blockIndex: i,
      paraId: item.paraId,
      fingerprint: item.fingerprint,
      contextBeforeHash: digest(...beforeSlice),
      contextAfterHash: digest(...afterSlice),
      occurrenceIndex: occ,
      duplicateCount: counts.get(item.fingerprint) ?? 1,
      text: item.text,
    };
    paragraphs.push(entry);
    byBlockIndex.set(i, entry);
  }
  return { totalBlocks: blockFingerprints.length, blocks, paragraphs, byBlockIndex };
}

export function readDocxParagraphTarget(bytes: Buffer, blockIndex: number): DocxParagraphTargetInfo | null {
  if (!Number.isInteger(blockIndex) || blockIndex < 0) return null;
  const { byBlockIndex } = readDocxAllParagraphTargets(bytes);
  return byBlockIndex.get(blockIndex) ?? null;
}

// ---------------------------------------------------------------------------
// Pure-JS XLSX workbook & range target inspection (no external worker needed)
// ---------------------------------------------------------------------------

export interface XlsxSheetTargetSummary {
  id: string;
  name: string;
  part: string;
}

export interface XlsxRangeTargetResult {
  sheetId: string;
  sheetName: string;
  sheetPart: string;
  rangeA1: string;
  expectedSheetStructHash: string;
  expectedRangeValuesHash: string;
  targetContextHash: string;
  expectedOrderKeysHash: string;
  cells: Array<{ address: string; value: string; formula?: string; type?: string; hasCachedValue?: boolean }>;
  snippet: string;
}

export interface XlsxSheetTargetResult {
  expectedSheetContentHash: string;
  sheetId: string;
  sheetName: string;
  sheetPart: string;
  expectedSheetStructHash: string;
}

function colLettersToIndex(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    col = col * 26 + (code - 64);
  }
  return col - 1;
}

function colIndexToLetters(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]{1,4})\$?(\d{1,7})$/.exec(ref.trim());
  if (!m) return null;
  const col = colLettersToIndex(m[1].toUpperCase());
  const row = Number(m[2]) - 1;
  if (col < 0 || col >= 16_384 || !Number.isSafeInteger(row) || row < 0 || row >= 1_048_576) return null;
  return { row, col };
}

export function parseA1Range(rangeA1: string): { row0: number; row1: number; col0: number; col1: number; canonical: string } | null {
  const parts = rangeA1.trim().split(':');
  if (parts.length < 1 || parts.length > 2) return null;
  const a = parseCellRef(parts[0]);
  const b = parts.length === 2 ? parseCellRef(parts[1]) : a;
  if (!a || !b) return null;
  const row0 = Math.min(a.row, b.row);
  const row1 = Math.max(a.row, b.row);
  const col0 = Math.min(a.col, b.col);
  const col1 = Math.max(a.col, b.col);
  const startA1 = `${colIndexToLetters(col0)}${row0 + 1}`;
  const endA1 = `${colIndexToLetters(col1)}${row1 + 1}`;
  return { row0, row1, col0, col1, canonical: startA1 === endA1 ? startA1 : `${startA1}:${endA1}` };
}

function parseSaxBytes(parser: SaxesParser<{ xmlns: true; position: false }>, bytes: Uint8Array) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
    parser.write(decoder.decode(bytes.subarray(offset, offset + 64 * 1024), { stream: true }));
  }
  parser.write(decoder.decode()).close();
}

function parseSharedStringsXml(data: Uint8Array | undefined): string[] {
  if (!data) return [];
  const parser = new SaxesParser({ xmlns: true, position: false });
  const strings: string[] = [];
  let inSi = false;
  let inT = false;
  let inPhonetic = false;
  let current = '';

  parser.on('doctype', () => invalidPackage());
  parser.on('error', () => invalidPackage());
  parser.on('opentag', (tag) => {
    if (tag.local === 'si') {
      inSi = true;
      current = '';
    } else if (tag.local === 'rPh') {
      inPhonetic = true;
    } else if (inSi && !inPhonetic && tag.local === 't') {
      inT = true;
    }
  });
  parser.on('text', (text) => {
    if (inSi && inT && !inPhonetic) current += text;
  });
  parser.on('closetag', (tag) => {
    if (tag.local === 't') inT = false;
    else if (tag.local === 'rPh') inPhonetic = false;
    else if (tag.local === 'si') {
      inSi = false;
      strings.push(current);
      current = '';
    }
  });
  parseSaxBytes(parser, data);
  return strings;
}

export function readXlsxWorkbookTargets(bytes: Buffer): { format: 'xlsx'; sheets: XlsxSheetTargetSummary[] } {
  const wbPath = 'xl/workbook.xml';
  const relPath = 'xl/_rels/workbook.xml.rels';
  const names = new Set<string>();
  const parts = readParts(bytes, new Set([wbPath, relPath]), MAX_PACKAGE_BYTES, names);
  const workbook = xml(parts[wbPath], SPREADSHEET, 'workbook');
  const relationships = xml(parts[relPath], PACKAGE_REL, 'Relationships');

  const sheetPaths = new Map<string, string>();
  for (const el of relationships.elements) {
    if (el.name !== 'Relationship' || el.attrs.TargetMode === 'External') continue;
    const relType = el.attrs.Type ?? '';
    if (!relType.endsWith('/worksheet') && relType !== OFFICE_REL + '/worksheet') continue;
    const resolved = resolveRelationship(wbPath, el.attrs.Target ?? '', names);
    if (resolved.startsWith('xl/') && !resolved.includes('..')) {
      sheetPaths.set(el.attrs.Id, resolved);
    }
  }

  const sheetsNode = child(workbook.elements, 0, SPREADSHEET, 'sheets');
  const sheetsIndex = sheetsNode ? workbook.elements.indexOf(sheetsNode) : -1;
  const sheets: XlsxSheetTargetSummary[] = [];
  if (sheetsIndex >= 0) {
    for (const el of workbook.elements) {
      if (el.parentIndex !== sheetsIndex || el.namespace !== SPREADSHEET || el.name !== 'sheet') continue;
      const rId = Object.entries(el.attrs).find(([k]) => k === 'r:id' || k.endsWith(':id'))?.[1];
      const part = rId ? sheetPaths.get(rId) : undefined;
      const id = el.attrs.sheetId ?? String(sheets.length + 1);
      const name = el.attrs.name ?? `Sheet${sheets.length + 1}`;
      if (part) sheets.push({ id, name, part });
    }
  }
  if (sheets.length === 0) invalidPackage();
  if (new Set(sheets.map(sheet => sheet.id)).size !== sheets.length ||
      new Set(sheets.map(sheet => sheet.name)).size !== sheets.length) invalidPackage();
  return { format: 'xlsx', sheets };
}

export function readXlsxRangeTarget(
  bytes: Buffer,
  sheetSelector: string,
  rangeA1: string,
  visit?: (row: number, col: number, value: string, formula: string | null) => void,
): XlsxRangeTargetResult | null {
  const wb = readXlsxWorkbookTargets(bytes);
  const sheet =
    wb.sheets.find((s) => s.id === sheetSelector) ??
    wb.sheets.find((s) => s.name === sheetSelector) ??
    wb.sheets.find((s) => s.part === sheetSelector);
  if (!sheet) return null;

  const parsedRange = parseA1Range(rangeA1);
  if (!parsedRange) return null;
  const totalRangeCells = (parsedRange.row1 - parsedRange.row0 + 1) * (parsedRange.col1 - parsedRange.col0 + 1);
  const dense = totalRangeCells <= LEGACY_DENSE_RANGE_CELLS;

  const sharedStringsPath = 'xl/sharedStrings.xml';
  const parts = readParts(bytes, new Set([sheet.part, sharedStringsPath]));
  const sheetBytes = parts[sheet.part];
  if (!sheetBytes) return null;
  const sharedStrings = parseSharedStringsXml(parts[sharedStringsPath]);

  // Stream-parse worksheet XML for structure hash + target range cell map
  const structHash = createHash('sha256');
  structHash.update(`sheet:${sheet.id}:${sheet.name}\n`);

  interface CellEntry {
    t: string;
    v: string;
    f: string | null;
    fAttrs: string;
    hasV: boolean;
  }
  const rangeHash = createHash('sha256').update(`range:${sheet.id}:${parsedRange.canonical}\n`);
  const contextHash = createHash('sha256').update(`context:${sheet.id}:${parsedRange.canonical}\n`);
  const orderKeysHash = createHash('sha256').update(`order:${sheet.id}:${parsedRange.canonical}\n`);
  if (!dense) {
    rangeHash.update('sparse-v1\n');
    orderKeysHash.update('sparse-v1\n');
  }
  const snippetCells: XlsxRangeTargetResult['cells'] = [];
  let lastPosition = -1;
  const append = (row: number, col: number, entry?: CellEntry) => {
    if (visit) {
      if (entry) visit(row, col, entry.v, entry.f);
      return;
    }
    const a1 = `${colIndexToLetters(col)}${row + 1}`;
    rangeHash.update(JSON.stringify([a1, entry?.t ?? '', entry?.v ?? '', entry?.f ?? null, entry?.fAttrs ?? ''])).update('\n');
    if (col === parsedRange.col0) {
      orderKeysHash.update(JSON.stringify([row, entry?.v ?? '', entry?.f ?? null])).update('\n');
    }
    if (entry && snippetCells.length < 1000) {
      snippetCells.push({
        address: a1,
        value: entry.v,
        ...(entry.f !== null ? { formula: entry.f, hasCachedValue: entry.hasV } : {}),
        type: entry.t,
      });
    }
  };
  const rangeCells = new Map<string, CellEntry>();
  const sharedFormulaMasters = new Map<string, string>();
  const selectedSharedFormulas = new Set<string>();
  const contextualSharedFormulas = new Set<string>();

  const parser = new SaxesParser({ xmlns: true, position: false });
  let currentRowNum = 0;
  let autoColIdx = 0;

  let inCell = false;
  let cellRef = '';
  let cellRow = -1;
  let cellCol = -1;
  let cellType = '';
  let cellInRange = false;
  let cellInContext = false;

  let inV = false;
  let inF = false;
  let inIs = false;
  let inIsT = false;
  let vBuf = '';
  let fBuf = '';
  let fAttrs = '';
  let sharedFormulaId: string | null = null;
  let hasFormula = false;
  let hasV = false;
  let isBuf = '';

  const attrStr = (attrs: Record<string, { value: string }>, key: string) => attrs[key]?.value ?? '';

  parser.on('doctype', () => invalidPackage());
  parser.on('error', () => invalidPackage());
  parser.on('opentag', (tag) => {
    const local = tag.local;
    const attrs = tag.attributes as Record<string, { value: string }>;

    if (local === 'dimension') {
      structHash.update(`dim:${attrStr(attrs, 'ref')}\n`);
    } else if (local === 'col') {
      structHash.update(`col:${attrStr(attrs, 'min')}:${attrStr(attrs, 'max')}:${attrStr(attrs, 'hidden')}\n`);
    } else if (local === 'mergeCell') {
      structHash.update(`merge:${attrStr(attrs, 'ref')}\n`);
    } else if (local === 'autoFilter') {
      structHash.update(`filter:${attrStr(attrs, 'ref')}\n`);
    } else if (local === 'pane') {
      structHash.update(`pane:${attrStr(attrs, 'xSplit')}:${attrStr(attrs, 'ySplit')}:${attrStr(attrs, 'topLeftCell')}\n`);
    } else if (local === 'tablePart') {
      const rId = Object.entries(attrs).find(([k]) => k === 'r:id' || k.endsWith(':id'))?.[1]?.value ?? '';
      structHash.update(`table:${rId}\n`);
    } else if (local === 'row') {
      const rAttr = Number(attrStr(attrs, 'r'));
      currentRowNum = Number.isInteger(rAttr) && rAttr > 0 ? rAttr : currentRowNum + 1;
      autoColIdx = 0;
      structHash.update(`row:${currentRowNum}:${attrStr(attrs, 'hidden')}\n`);
    } else if (local === 'c') {
      inCell = true;
      cellRef = attrStr(attrs, 'r');
      cellType = attrStr(attrs, 't');
      const parsed = cellRef ? parseCellRef(cellRef) : null;
      if (parsed) {
        cellRow = parsed.row;
        cellCol = parsed.col;
        autoColIdx = parsed.col + 1;
      } else {
        cellRow = Math.max(0, currentRowNum - 1);
        cellCol = autoColIdx++;
        cellRef = `${colIndexToLetters(cellCol)}${cellRow + 1}`;
      }
      structHash.update(`c:${cellRef}\n`);
      const selectedRow = cellRow >= parsedRange.row0 && cellRow <= parsedRange.row1;
      const selectedColumn = cellCol >= parsedRange.col0 && cellCol <= parsedRange.col1;
      cellInRange = selectedRow && selectedColumn;
      cellInContext = !visit && (selectedRow || selectedColumn);
      vBuf = '';
      fBuf = '';
      fAttrs = '';
      sharedFormulaId = null;
      hasFormula = false;
      hasV = false;
      isBuf = '';
    } else if (inCell && local === 'f') {
      const kind = attrStr(attrs, 't');
      const ref = attrStr(attrs, 'ref');
      const id = attrStr(attrs, 'si');
      inF = cellInRange || cellInContext || (!visit && kind === 'shared');
      hasFormula = cellInRange || cellInContext;
      fAttrs = `${kind}|${ref}|${id}`;
      if (!visit && kind === 'shared') {
        if (!id) invalidPackage();
        sharedFormulaId = id;
        if (cellInRange) selectedSharedFormulas.add(id);
        if (cellInContext) contextualSharedFormulas.add(id);
      }
    } else if (inCell && (cellInRange || cellInContext)) {
      if (local === 'v') {
        inV = true;
        hasV = true;
      } else if (local === 'is') {
        inIs = true;
      } else if (inIs && local === 't') {
        inIsT = true;
      }
    }
  });

  parser.on('text', (text) => {
    if (!inCell) return;
    if (inF) fBuf += text;
    else if ((cellInRange || cellInContext) && inV) vBuf += text;
    else if ((cellInRange || cellInContext) && inIs && inIsT) isBuf += text;
  });

  parser.on('closetag', (tag) => {
    const local = tag.local;
    if (local === 'v') inV = false;
    else if (local === 'f') {
      if (sharedFormulaId !== null && fBuf) {
        if (sharedFormulaMasters.has(sharedFormulaId)) invalidPackage();
        sharedFormulaMasters.set(sharedFormulaId, JSON.stringify([cellRef, fAttrs, fBuf]));
      }
      inF = false;
    }
    else if (local === 't') inIsT = false;
    else if (local === 'is') inIs = false;
    else if (local === 'c' && inCell) {
      if (cellInRange || cellInContext) {
        let resolvedValue = vBuf;
        if (cellType === 's') {
          const idx = Number(vBuf);
          resolvedValue = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : vBuf;
        } else if (cellType === 'inlineStr') {
          resolvedValue = isBuf;
        }
        const entry = {
          t: cellType || (hasFormula ? 'formula' : 'n'),
          v: resolvedValue,
          f: hasFormula ? fBuf : null,
          fAttrs: hasFormula ? fAttrs : '',
          hasV,
        };
        if (cellInContext) contextHash.update(JSON.stringify([cellRow, cellCol, entry])).update('\n');
        if (!cellInRange) {
          inCell = false;
          return;
        }
        if (dense) {
          const key = `${cellRow}:${cellCol}`;
          if (rangeCells.has(key)) invalidPackage();
          rangeCells.set(key, entry);
        } else {
          // OOXML rows and cells are in ascending index order. Missing cells are
          // implicit blanks bound to the canonical range, so no blank loop is needed.
          const position = cellRow * 16_384 + cellCol;
          if (position <= lastPosition) invalidPackage();
          lastPosition = position;
          append(cellRow, cellCol, entry);
        }
      }
      inCell = false;
      cellInRange = false;
    }
  });

  parseSaxBytes(parser, sheetBytes);

  if (dense) {
    for (let row = parsedRange.row0; row <= parsedRange.row1; row++) {
      for (let col = parsedRange.col0; col <= parsedRange.col1; col++) {
        append(row, col, rangeCells.get(`${row}:${col}`));
      }
    }
  }

  for (const id of [...selectedSharedFormulas].sort()) {
    const definition = sharedFormulaMasters.get(id);
    if (!definition) invalidPackage();
    rangeHash.update('shared:').update(definition).update('\n');
    orderKeysHash.update('shared:').update(definition).update('\n');
  }

  for (const id of [...contextualSharedFormulas].sort()) {
    const definition = sharedFormulaMasters.get(id);
    if (!definition) invalidPackage();
    contextHash.update(definition).update('\n');
  }

  const snippetText = snippetCells
    .map((c) => `${c.address} ${c.formula !== undefined ? '=' + c.formula : c.value}`)
    .join('\n');

  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    targetContextHash: contextHash.digest('hex'),
    sheetPart: sheet.part,
    rangeA1: parsedRange.canonical,
    expectedSheetStructHash: structHash.digest('hex'),
    expectedRangeValuesHash: rangeHash.digest('hex'),
    expectedOrderKeysHash: orderKeysHash.digest('hex'),
    cells: snippetCells,
    snippet: snippetText,
  };
}

/** Check whether the sheet bytes distinguish selected rows and columns without stable record IDs. */
export function xlsxGridTargetIsUnique(bytes: Buffer, selector: {
  sheetId: string; rangeA1?: string; axis?: 'row' | 'col'; start?: number; end?: number;
}) {
  const range = selector.rangeA1 === undefined ? null : parseA1Range(selector.rangeA1);
  const rowBounds = selector.axis === 'row' ? [selector.start!, selector.end!] : range ? [range.row0, range.row1] : null;
  const colBounds = selector.axis === 'col' ? [selector.start!, selector.end!] : range ? [range.col0, range.col1] : null;
  const rows = new Map<string, number>();
  const selectedRows = new Set<string>();
  const columns = new Map<number, ReturnType<typeof createHash>>();
  let currentRow = -1;
  let rowHash = createHash('sha256');
  const recordRow = () => {
    if (currentRow < 0 || !rowBounds) return;
    const signature = rowHash.digest('hex');
    rows.set(signature, Math.min(2, (rows.get(signature) ?? 0) + 1));
    if (currentRow >= rowBounds[0] && currentRow <= rowBounds[1]) selectedRows.add(signature);
  };
  const workbook = readXlsxRangeTarget(bytes, selector.sheetId, 'A1:XFD1048576', (row, col, value, formula) => {
    if (rowBounds) {
      if (row !== currentRow) {
        recordRow();
        rowHash = createHash('sha256');
        currentRow = row;
      }
      rowHash.update(JSON.stringify([col, value, formula])).update('\n');
    }
    if (colBounds) {
      let hash = columns.get(col);
      if (!hash) {
        hash = createHash('sha256');
        columns.set(col, hash);
      }
      hash.update(JSON.stringify([row, value, formula])).update('\n');
    }
  });
  if (!workbook) return false;
  recordRow();
  if (rowBounds && (selectedRows.size !== rowBounds[1] - rowBounds[0] + 1 ||
      [...selectedRows].some(signature => rows.get(signature) !== 1))) return false;
  if (!colBounds) return true;
  const colCounts = new Map<string, number>();
  const selectedColumns: string[] = [];
  for (const [col, hash] of columns) {
    const signature = hash.digest('hex');
    colCounts.set(signature, Math.min(2, (colCounts.get(signature) ?? 0) + 1));
    if (col >= colBounds[0] && col <= colBounds[1]) selectedColumns.push(signature);
  }
  return selectedColumns.length === colBounds[1] - colBounds[0] + 1 &&
    selectedColumns.every(signature => colCounts.get(signature) === 1);
}

export function searchXlsxRange(bytes: Buffer, sheet: string, query: string, afterRow: number, afterCol: number) {
  const needle = query.trim().toLowerCase();
  let first: { row: number; col: number } | undefined;
  let next: { row: number; col: number } | undefined;
  const target = readXlsxRangeTarget(bytes, sheet, 'A1:XFD1048576', (row, col, value, formula) => {
    if (!needle || (!value.toLowerCase().includes(needle) && !(formula && ('=' + formula).toLowerCase().includes(needle)))) return;
    first ??= { row, col };
    if (!next && (row > afterRow || (row === afterRow && col > afterCol))) next = { row, col };
  });
  if (!target) throw new ArtifactError('INVALID_INPUT', 'シートが見つかりません。', 400);
  return { match: next ?? first ?? null };
}

export function readXlsxSheetTarget(
  bytes: Buffer,
  sheetSelector: string,
): XlsxSheetTargetResult | null {
  const full = readXlsxRangeTarget(bytes, sheetSelector, 'A1:XFD1048576');
  if (!full) return null;
  return {
    sheetId: full.sheetId,
    sheetName: full.sheetName,
    sheetPart: full.sheetPart,
    expectedSheetStructHash: full.expectedSheetStructHash,
    expectedSheetContentHash: full.expectedRangeValuesHash,
  };
}

export function readXlsxRowColTarget(
  bytes: Buffer,
  sheetSelector: string,
  axis: 'row' | 'col',
  start: number,
  end: number,
) {
  const size = axis === 'row' ? 1_048_576 : 16_384;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end >= size) {
    return null;
  }
  const rangeA1 = axis === 'row'
    ? `A${start + 1}:XFD${end + 1}`
    : `${colIndexToLetters(start)}1:${colIndexToLetters(end)}1048576`;
  const range = readXlsxRangeTarget(bytes, sheetSelector, rangeA1);
  return range && { ...range, axis, start, end };
}


type ReplayableOfficeFormat = 'pptx' | 'xlsx';
const MAX_HISTORY_PACKAGE_BYTES = 32 * 1024 * 1024;
const SLIDE_PART = /^ppt\/slides\/slide[0-9]+\.xml$/;
const SHEET_PART = /^xl\/worksheets\/sheet[0-9]+\.xml$/;
const PPTX_LOCAL_OPERATIONS = new Set(['pptx.set_shape_text', 'pptx.move_shape', 'pptx.set_shape_bounds']);

function readReplayPackage(format: ReplayableOfficeFormat, bytes: Buffer) {
  const entries = readParts(bytes, null, MAX_HISTORY_PACKAGE_BYTES);
  if (Object.keys(entries).some(name => name.startsWith('_xmlsignatures/'))) return null;
  if (format === 'xlsx') {
    // Permit sheet-level replay only in workbooks without formulas, references
    // stored outside cells, or workbook features that can derive data from them.
    const allowed = /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core)\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|theme\/theme[0-9]+\.xml))$/;
    if (Object.keys(entries).some(name => !SHEET_PART.test(name) && !allowed.test(name))) return null;
    const workbook = xml(entries['xl/workbook.xml'], SPREADSHEET, 'workbook');
    if (workbook.elements.some(node => node.name === 'definedName' || node.name === 'externalReferences')) return null;
    const sheetChildren = new Set(['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData',
      'sheetProtection', 'mergeCells', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter']);
    for (const name of Object.keys(entries).filter(name => SHEET_PART.test(name))) {
      const sheet = xml(entries[name], SPREADSHEET, 'worksheet');
      if (sheet.elements.some(node => node.name === 'f' || (node.parentIndex === 0 && !sheetChildren.has(node.name)))) return null;
    }
  }
  return entries;
}

function withoutUtf8XmlDeclaration(source: string): string {
  return source.replace(/^<\?xml\s+version=(["'])1\.0\1(?:\s+encoding=(["'])utf-8\2)?\s*\?>\r?\n?/i, '');
}

function equalWorkbookPart(name: string, before: Uint8Array, after: Uint8Array): boolean {
  if (name !== 'xl/workbook.xml' && name !== 'xl/_rels/workbook.xml.rels') return false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return withoutUtf8XmlDeclaration(decoder.decode(before)) === withoutUtf8XmlDeclaration(decoder.decode(after));
}

function officePartDifferences(
  format: ReplayableOfficeFormat,
  before: NonNullable<ReturnType<typeof readReplayPackage>>,
  after: NonNullable<ReturnType<typeof readReplayPackage>>,
): string[] | null {
  const keys = Object.keys(before);
  if (keys.length !== Object.keys(after).length) return null;
  const pattern = format === 'pptx' ? SLIDE_PART : SHEET_PART;
  const changed: string[] = [];
  for (const key of keys) {
    if (!Object.hasOwn(after, key)) return null;
    const original = before[key];
    if (Buffer.from(original.buffer, original.byteOffset, original.byteLength).equals(after[key])) continue;
    if (format === 'xlsx' && equalWorkbookPart(key, original, after[key])) continue;
    if (!pattern.test(key)) return null;
    changed.push(key);
  }
  return changed.sort();
}

function readReplayCells(bytes: Uint8Array) {
  const { source, elements } = xml(bytes, SPREADSHEET, 'worksheet');
  const cells = new Map<string, XmlParsedElement>();
  const skeleton: string[] = [];
  let offset = 0;
  for (const cell of elements) {
    if (cell.name !== 'c' || cell.namespace !== SPREADSHEET || cell.parentIndex === null) continue;
    const row = elements[cell.parentIndex];
    if (row.name !== 'row' || row.parentIndex === null || elements[row.parentIndex].name !== 'sheetData') return null;
    const address = cell.attrs.r;
    if (!address || !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(address) || cells.has(address)) return null;
    skeleton.push(source.slice(offset, cell.start), address);
    cells.set(address, cell);
    offset = cell.end;
  }
  skeleton.push(source.slice(offset));
  skeleton[0] = withoutUtf8XmlDeclaration(skeleton[0]);
  return { source, cells, skeletonHash: digest(JSON.stringify(skeleton)) };
}

function xlsxCellDifferences(before: Uint8Array, after: Uint8Array): string[] | null {
  const base = readReplayCells(before);
  const edited = readReplayCells(after);
  if (!base || !edited || base.skeletonHash !== edited.skeletonHash) return null;
  return [...base.cells].filter(([address, cell]) =>
    snippet(base.source, cell) !== snippet(edited.source, edited.cells.get(address)!)).map(([address]) => address);
}

function applyXlsxCellReplacements(
  live: Uint8Array, before: Uint8Array, after: Uint8Array, addresses: string[],
) {
  const current = readReplayCells(live);
  const base = readReplayCells(before);
  const edited = readReplayCells(after);
  if (!current || !base || !edited || current.skeletonHash !== base.skeletonHash) return null;
  const patches: Array<{ start: number; end: number; value: string }> = [];
  for (const address of addresses) {
    const cell = current.cells.get(address);
    const prior = base.cells.get(address);
    const next = edited.cells.get(address);
    if (!cell || !prior || !next || snippet(current.source, cell) !== snippet(base.source, prior)) return null;
    patches.push({ start: cell.start, end: cell.end, value: snippet(edited.source, next) });
  }
  const chunks: string[] = [];
  let offset = 0;
  for (const { start, end, value } of patches.sort((a, b) => a.start - b.start)) {
    chunks.push(current.source.slice(offset, start), value);
    offset = end;
  }
  chunks.push(current.source.slice(offset));
  return Buffer.from(chunks.join(''));
}

function officeReplayRegions(
  format: ReplayableOfficeFormat,
  from: NonNullable<ReturnType<typeof readReplayPackage>>,
  to: NonNullable<ReturnType<typeof readReplayPackage>>,
) {
  return officePartDifferences(format, from, to)?.flatMap(part => {
    const cells = format === 'xlsx' ? xlsxCellDifferences(from[part], to[part]) : null;
    return cells?.length ? cells.map(cell => part + '#' + cell) : [part];
  }).sort();
}

export function proveOfficeEditScope(format: string, before: Buffer, after: Buffer, operations: AdapterOperation[]) {
  if (format !== 'pptx' && format !== 'xlsx') return undefined;
  if (operations.length === 0 || operations.some(({ op }) =>
    format === 'pptx' ? !PPTX_LOCAL_OPERATIONS.has(op) : op !== 'xlsx.set_cell')) return undefined;
  try {
    const previous = readReplayPackage(format, before);
    const next = readReplayPackage(format, after);
    const regionKeys = previous && next && officeReplayRegions(format, previous, next);
    if (regionKeys?.length) return { kind: 'office_parts_v1', regionKeys };
  } catch {
    // A valid edit can still lack sufficient proof for replay across other edits.
  }
  return undefined;
}

export function replayOfficeEdit(
  format: ReplayableOfficeFormat, currentBytes: Buffer, fromBytes: Buffer, toBytes: Buffer, expectedParts: string[],
): Buffer {
  try {
    const current = readReplayPackage(format, currentBytes);
    const from = readReplayPackage(format, fromBytes);
    const to = readReplayPackage(format, toBytes);
    if (current && from && to) {
      const regions = officeReplayRegions(format, from, to);
      if (regions?.length && JSON.stringify(regions) === JSON.stringify(expectedParts)) {
        const byPart = new Map<string, string[]>();
        for (const region of regions) {
          const [part, cell] = region.split('#');
          const cells = byPart.get(part) ?? [];
          if (cell) cells.push(cell);
          byPart.set(part, cells);
        }
        for (const [part, cells] of byPart) {
          if (!Object.hasOwn(current, part)) throw new Error('Missing package part');
          if (cells.length) {
            const patched = applyXlsxCellReplacements(current[part], from[part], to[part], cells);
            if (!patched) throw new Error('Cell snapshot mismatch');
            current[part] = patched;
          } else {
            const before = from[part];
            if (!Buffer.from(before.buffer, before.byteOffset, before.byteLength).equals(current[part])) {
              throw new Error('Package part snapshot mismatch');
            }
            current[part] = to[part];
          }
        }
        return Buffer.from(zipSync(current, { level: 0 }));
      }
    }
  } catch {
    // Do not write a new revision if the current package cannot be verified.
  }
  throw new ArtifactError('UNDO_SEMANTIC_CONFLICT', '他の更新と競合するため、この操作を安全に変更できません。', 409);
}
