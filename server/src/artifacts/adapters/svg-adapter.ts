import { ArtifactError, unsupportedOperationError } from '../errors.js';
import type {
  AdapterEditResult,
  AdapterOperation,
  AdapterVerifyResult,
  OperationCapability,
  TargetResolutionResult,
  TargetSelector,
} from '../types.js';
import { browserVerifyCapability, literalSearchReplace, sha256Buffer, splitLines, type AdapterCapabilityContext, type AdapterFileMeta, type FormatAdapter } from './base.js';
import { verifySvg } from './svg-verifier.js';

import { editMarkup, elementMetadata, markupCapabilities, markupElements } from './markup-edit.js';

// Child ordinals are zero-based, including the SVG root at [0].
function svgStructuralPaths(elements: ReturnType<typeof markupElements>): number[][] {
  const paths: number[][] = [];
  const nextChild = new Map<number | null, number>();
  for (const { index, parentIndex } of elements) {
    const ordinal = nextChild.get(parentIndex) ?? 0;
    paths[index] = [...(parentIndex === null ? [] : paths[parentIndex]), ordinal];
    nextChild.set(parentIndex, ordinal + 1);
  }
  return paths;
}

export class SvgAdapter implements FormatAdapter {
  readonly format = 'svg' as const;
  readonly previewKind = 'svg' as const;
  readonly directEditUiSupported = true;
  readonly targetPinSupported = true;
  readonly requiresExternalWorker = false;

  getOperations(ctx: AdapterCapabilityContext): OperationCapability[] {
    const workerReady = ctx.runtimeProfile !== 'base_chatui' && ctx.sandboxAvailable;
    const remediation =
      ctx.runtimeProfile === 'base_chatui'
        ? 'deploy/setup-doc-runtime.sh を実行してください。'
        : 'bubblewrap サンドボックスを有効化してください。';
    return [
      ...markupCapabilities('svg'),
      browserVerifyCapability(ctx),
      { operation: 'create', availability: 'supported', scope: 'mcp_and_ui' },
      { operation: 'get_structure', availability: 'supported', scope: 'mcp_and_ui' },
      { operation: 'read_range', availability: 'supported', scope: 'mcp_and_ui' },
      { operation: 'edit', availability: 'supported', scope: 'mcp_and_ui' },
      { operation: 'verify', availability: 'supported', scope: 'mcp_and_ui' },
      {
        operation: 'export:png',
        availability: workerReady ? 'supported' : 'disabled_by_resource_tier',
        scope: 'mcp_and_ui',
        remediation: workerReady ? undefined : remediation,
      },
      {
        operation: 'render_png',
        availability: workerReady ? 'supported' : 'disabled_by_resource_tier',
        scope: 'mcp_only',
        remediation: workerReady ? undefined : remediation,
      },
    ];
  }

  create(params: Record<string, unknown>, _meta: AdapterFileMeta): Buffer {
    if (typeof params.content === 'string') {
      return Buffer.from(params.content, 'utf8');
    }
    const width = Number(params.width ?? 400);
    const height = Number(params.height ?? 300);
    const body = typeof params.body === 'string' ? params.body : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">\n${body}\n</svg>\n`;
    return Buffer.from(svg, 'utf8');
  }

  getStructure(buffer: Buffer, _meta: AdapterFileMeta): Record<string, unknown> {
    const text = buffer.toString('utf8');
    let elements: ReturnType<typeof markupElements> = [];
    try {
      elements = markupElements(text, 'svg');
    } catch (error) {
      if (!(error instanceof ArtifactError)) throw error;
    }
    const paths = svgStructuralPaths(elements);
    return {
      format: 'svg',
      viewBox: resolveSvgViewport(text)?.expectedViewBox ?? null,
      preserveAspectRatio: elements[0]?.attrs.preserveAspectRatio ?? 'xMidYMid meet',
      lineCount: splitLines(text).length,
      svgSha256: sha256Buffer(buffer),
      elements: elementMetadata(elements).map(element => ({ ...element, structuralPath: paths[element.index] })),
    };
  }

  readRange(buffer: Buffer, range: Record<string, unknown>, _meta: AdapterFileMeta): Record<string, unknown> {
    const text = buffer.toString('utf8');
    if (range.targetMetadata === true || range.targetMetadata === 'true') {
      let viewport: SvgViewportInfo | null = null;
      try {
        viewport = resolveSvgViewport(text);
      } catch {
        return { target: null };
      }
      if (!viewport) return { target: null };
      return {
        target: {
          expectedViewBox: viewport.expectedViewBox,
          viewBoxRect: viewport.viewBoxRect,
          preserveAspectRatio: viewport.preserveAspectRatio,
          expectedSvgSha256: sha256Buffer(buffer),
        },
      };
    }
    const lines = splitLines(text);
    const startLine = Math.max(1, Number(range.startLine ?? 1));
    const endLine = Math.min(lines.length, Math.max(startLine, Number(range.endLine ?? lines.length)));
    return {
      startLine,
      endLine,
      totalLines: lines.length,
      text: lines.slice(startLine - 1, endLine).join('\n'),
    };
  }

  applyOperations(buffer: Buffer, operations: AdapterOperation[], _meta: AdapterFileMeta): AdapterEditResult {
    let text = buffer.toString('utf8');
    for (const op of operations) {
      if (op.op === 'replace_source' && typeof op.content === 'string') {
        text = op.content;
      } else if (op.op === 'search_replace' && typeof op.search === 'string' && typeof op.replace === 'string') {
        text = literalSearchReplace(text, op.search, op.replace, Boolean(op.all));
      } else {
        const edited = editMarkup(text, op, 'svg');
        if (edited !== undefined) {
          text = edited;
          continue;
        }
        throw unsupportedOperationError(op.op, 'unsupported_by_format', `SVG adapter does not support op '${op.op}'.`);
      }
    }
    return {
      buffer: Buffer.from(text, 'utf8'),
      summary: `Updated SVG (${operations.length} op${operations.length === 1 ? '' : 's'})`,
    };
  }

  getMandatoryStructuralChecks(_meta: AdapterFileMeta): string[] {
    return ['svg_encoding', 'svg_xml_syntax'];
  }

  verify(buffer: Buffer, _meta: AdapterFileMeta): AdapterVerifyResult {
    return verifySvg(buffer);
  }

  resolveTarget(buffer: Buffer, selector: TargetSelector, _meta: AdapterFileMeta): TargetResolutionResult {
    const text = buffer.toString('utf8');

    if (selector.kind === 'svg_region') {
      let viewport: SvgViewportInfo | null = null;
      try {
        viewport = resolveSvgViewport(text);
      } catch (error) {
        if (!(error instanceof ArtifactError)) throw error;
        return { status: 'needs_review', reason: 'invalid_svg_structure' };
      }
      if (!viewport || viewport.expectedViewBox !== selector.expectedViewBox) {
        return { status: 'needs_review', reason: 'viewbox_changed' };
      }
      if (sha256Buffer(buffer) !== selector.expectedSvgSha256) {
        return { status: 'needs_review', reason: 'svg_content_changed' };
      }
      const rect = selector.rectViewBox;
      if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) {
        return { status: 'needs_review', reason: 'invalid_svg_region' };
      }
      const [left, top, spanX, spanY] = viewport.viewBoxRect;
      const [x, y, width, height] = rect as number[];
      if (spanX <= 0 || spanY <= 0 || width <= 0 || height <= 0 || x < left || y < top ||
          x + width > left + spanX || y + height > top + spanY) {
        return { status: 'needs_review', reason: 'svg_region_out_of_bounds' };
      }
      return { status: 'resolved', resolvedCoords: { rectViewBox: rect } };
    }

    return { status: 'needs_review', reason: 'unsupported_selector_kind' };
  }
}

interface SvgViewportInfo {
  expectedViewBox: string;
  viewBoxRect: [number, number, number, number];
  preserveAspectRatio: string;
}

function parseSvgLengthPx(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(px)?$/i);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function resolveSvgViewport(text: string): SvgViewportInfo | null {
  const root = markupElements(text, 'svg')[0];
  if (!root) return null;
  const preserveAspectRatio = (root.attrs.preserveAspectRatio ?? 'xMidYMid meet').trim() || 'xMidYMid meet';
  const rawViewBox = root.attrs.viewBox;
  if (rawViewBox) {
    const bounds = rawViewBox.trim().split(/[\s,]+/).map(Number);
    if (bounds.length === 4 && bounds.every(Number.isFinite) && bounds[2] > 0 && bounds[3] > 0) {
      return {
        expectedViewBox: rawViewBox,
        viewBoxRect: [bounds[0], bounds[1], bounds[2], bounds[3]],
        preserveAspectRatio,
      };
    }
    return null;
  }
  const width = parseSvgLengthPx(root.attrs.width);
  const height = parseSvgLengthPx(root.attrs.height);
  if (width !== null && height !== null) {
    return {
      expectedViewBox: `0 0 ${width} ${height}`,
      viewBoxRect: [0, 0, width, height],
      preserveAspectRatio,
    };
  }
  return null;
}
