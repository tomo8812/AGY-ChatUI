import { pointRegionPt } from '../region-png.js';
import {
  getSelectorRegistration,
  selectorMatchesRegisteredFormat,
  type TargetSelectorKind,
} from '../../../../shared/target-selection-registry.js';
import { selectorHasDirectUi, selectorsForFormat } from '../target-selector-schema.js';
import { describeImageRegion, readImageDimensions } from './image-target.js';
import fs from 'node:fs';
import path from 'node:path';
import type { PreviewKind } from '../../types.js';
import { ArtifactError, unsupportedOperationError } from '../errors.js';
import type {
  AdapterEditResult,
  AdapterOperation,
  AdapterVerifyResult,
  ArtifactCapabilitiesResponse,
  ArtifactFormat,
  OperationCapability,
  RuntimeProfile,
  SandboxIsolationKind,
  StagingIsolationKind,
  TargetResolutionResult,
  TargetSelector,
} from '../types.js';
import { isSha256, sha256Buffer, type AdapterCapabilityContext, type AdapterFileMeta, type FormatAdapter, type ImageAnimationInspection } from './base.js';
import { BinaryAdapter } from './binary-adapter.js';
import { CodeAdapter } from './code-adapter.js';
import { CsvAdapter } from './csv-adapter.js';
import { DiffAdapter } from './diff-adapter.js';
import { HtmlAdapter } from './html-adapter.js';
import { MarkdownAdapter } from './markdown-adapter.js';
import { MermaidAdapter } from './mermaid-adapter.js';
import { SvgAdapter } from './svg-adapter.js';
import {
  parseA1Range,
  readDocxAllParagraphTargets,
  readDocxParagraphTarget,
  readPptxSlideTargets,
  readPptxTargets,
  readXlsxRangeTarget,
  readXlsxRowColTarget,
  readXlsxSheetTarget,
  readXlsxWorkbookTargets,
  searchXlsxRange,
} from './ooxml-target.js';
import { computePdfRegionDigest, inspectPdfDocument, pdfRectInPage, readPdfPageTarget } from './pdf-target.js';

const CHART_EDITS = ['chart.create', 'chart.update_title_and_legend', 'chart.update_series_data', 'chart.update_series_style', 'chart.add_or_remove_series'];

export const DOCUMENT_ACTIONS = {
  pptx: ['create', 'structure', 'read_range', 'verify', 'render_png', 'export:pdf', 'export:png',
    'pptx.set_shape_text', 'pptx.move_shape', 'pptx.set_shape_style', 'pptx.set_shape_bounds', 'pptx.add_shape', 'pptx.remove_shape', 'pptx.add_image',
    'pptx.add_table', 'pptx.set_table_cell', 'pptx.group_shapes', 'pptx.ungroup_shapes', 'pptx.add_slide', 'pptx.reorder_slide',
    'pptx.remove_slide', 'pptx.set_notes', 'pptx.smartart.get_structure', 'pptx.smartart.update_node_text', 'pptx.smartart.add_or_remove_node', ...CHART_EDITS],
  docx: ['create', 'structure', 'read_range', 'verify', 'render_png', 'export:pdf', 'export:md', 'export:html',
    'docx.set_paragraph_text', 'docx.set_page_size', 'docx.set_page_layout', 'docx.add_paragraph', 'docx.remove_paragraph',
    'docx.set_paragraph_style', 'docx.set_run_style', 'docx.set_list', 'docx.add_table', 'docx.set_table_cell', 'docx.add_image',
    'docx.patch_xml_text', 'docx.add_header_footer', 'docx.edit_header_footer', 'docx.add_footnote', 'docx.edit_footnote'],
  xlsx: ['create', 'structure', 'read_range', 'verify', 'render_png', 'export:pdf', 'export:png', 'export:csv', 'xlsx.set_cell', 'xlsx.set_cell_style', 'xlsx.set_formula', 'xlsx.mutate_rows', 'xlsx.mutate_columns',
    'xlsx.set_merge', 'xlsx.add_conditional_format', 'xlsx.set_data_validation', 'xlsx.set_auto_filter',
    'xlsx.add_sheet', 'xlsx.duplicate_sheet', 'xlsx.reorder_sheet', 'xlsx.rename_sheet', 'xlsx.remove_sheet', 'xlsx.remove_empty_sheet', 'xlsx.set_sheet_visibility', 'xlsx.set_defined_name', 'xlsx.set_page_setup',
    'xlsx.set_column_width', 'xlsx.set_row_height', 'xlsx.set_freeze_panes', ...CHART_EDITS],
  pdf: ['create', 'structure', 'read_range', 'verify', 'render_png', 'export:png', 'export:txt',
    'pdf.rotate_page', 'pdf.reorder_pages', 'pdf.remove_page', 'pdf.add_note', 'pdf.add_overlay'],
  image: ['create', 'structure', 'verify', 'render_png', 'export:png', 'export:jpg', 'export:jpeg', 'export:webp',
    'image.crop', 'image.resize', 'image.rotate', 'image.brightness', 'image.annotate', 'image.composite'],
  media: ['structure', 'verify', 'render_png', 'media.trim'],
} satisfies Partial<Record<ArtifactFormat, string[]>>;

// Operations exposed to the direct editor through the REST gateway.
const DIRECT_EDITOR_OPERATIONS = new Set([
  'pptx.set_shape_text', 'pptx.move_shape', 'pptx.set_shape_style', 'pptx.set_shape_bounds', 'pptx.add_shape', 'pptx.remove_shape', 'pptx.add_image',
  'pptx.add_table', 'pptx.set_table_cell', 'pptx.add_slide', 'pptx.reorder_slide', 'pptx.remove_slide',
  'docx.set_paragraph_text', 'docx.add_paragraph', 'docx.remove_paragraph', 'docx.set_paragraph_style', 'docx.set_run_style', 'docx.set_list',
  'docx.add_table', 'docx.set_table_cell', 'docx.add_image',
  'xlsx.set_cell', 'xlsx.set_cell_style', 'xlsx.set_formula', 'xlsx.mutate_rows', 'xlsx.mutate_columns',
  'xlsx.add_sheet', 'xlsx.duplicate_sheet', 'xlsx.reorder_sheet', 'xlsx.rename_sheet', 'xlsx.remove_sheet', 'xlsx.remove_empty_sheet',
  'xlsx.set_sheet_visibility', 'xlsx.set_column_width', 'xlsx.set_row_height', 'xlsx.set_freeze_panes',
  'image.crop', 'image.rotate', 'image.resize', 'image.annotate', 'media.trim',
]);

// Operations with genuine structural/sub-type constraints per format specification.
const LIMITED_OPERATIONS: Record<string, string> = {
  'pptx.add_image': 'PNG または JPEG。',
  'pptx.smartart.update_node_text': 'データモデルと描画キャッシュが対応付けできる既存ノードラベル。',
  'pptx.smartart.add_or_remove_node': 'LibreOffice の layoutDef 再計算と描画キャッシュ同期により、線形リスト・線形プロセス・Venn・循環・ピラミッド・マトリクス・階層図等の主要図種に対応（layoutDef の chMax 上限や LibreOffice 非対応レイアウトは unsupported_by_format を返却）。',
  'docx.set_paragraph_text': '複数ラン・書式指定に対応。フィールド・図形・ハイパーリンク・脚注参照等の保護ノードを含む段落は破壊的上書きを拒否。',
  'docx.add_image': 'PNG または JPEG。',
  'xlsx.mutate_rows': 'ブック横断参照を書き換え。ピボット・構造化テーブル・配列数式交差時は 422 で保護拒否。',
  'xlsx.mutate_columns': 'ブック横断参照を書き換え。ピボット・構造化テーブル・配列数式交差時は 422 で保護拒否。',
  'xlsx.rename_sheet': 'ブック横断参照を書き換え。動的参照や保護された構造への安全でない変更を拒否。',
  'xlsx.remove_sheet': '他シート参照や図形・テーブル依存がないシートを削除（最低 1 枚の可視シートを保持）。',
  'xlsx.remove_empty_sheet': '参照と内容を持たない空のワークシートを削除。',
  'media.trim': '一度の操作で一つの連続区間を抽出。',
  'image.rotate': '90 度単位の回転に対応。',
  'chart.create': '棒・縦棒・折線・円・ドーナツ・面・散布・複合/第 2 軸に対応（3D 特殊曲面・ピボットグラフ等は非対応）。',
  'chart.update_title_and_legend': '対応グラフ種別でタイトル・凡例を更新。',
  'chart.update_series_data': 'ローカル範囲または埋め込み XLSX とキャッシュを同時同期。',
  'chart.update_series_style': '対応グラフ種別の系列スタイルを更新。',
  'chart.add_or_remove_series': '対応グラフ種別の系列を追加・削除。',
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function inspectImageAnimationFromBuffer(content: Buffer, truncated = false): ImageAnimationInspection {
  if (content.length >= 6) {
    const header = content.toString('ascii', 0, 6);
    if (header === 'GIF87a' || header === 'GIF89a') {
      if (content.length < 13) return 'indeterminate';
      const packed = content[10];
      let pos = 13 + ((packed & 0x80) !== 0 ? 3 * (1 << ((packed & 0x07) + 1)) : 0);
      let frames = 0;
      while (pos < content.length) {
        const introducer = content[pos++];
        if (introducer === 0x3b) return frames >= 2 ? 'animated' : 'static';
        if (introducer === 0x2c) {
          if (++frames >= 2) return 'animated';
          if (pos + 9 > content.length) return 'indeterminate';
          const imgPacked = content[pos + 8];
          pos += 9 + ((imgPacked & 0x80) !== 0 ? 3 * (1 << ((imgPacked & 0x07) + 1)) : 0);
          if (pos >= content.length) return 'indeterminate';
          pos += 1; // LZW minimum code size
          let sawTerminator = false;
          while (pos < content.length) {
            const subLen = content[pos++];
            if (subLen === 0) {
              sawTerminator = true;
              break;
            }
            if (pos + subLen > content.length) return 'indeterminate';
            pos += subLen;
          }
          if (!sawTerminator) return 'indeterminate';
        } else if (introducer === 0x21) {
          if (pos >= content.length) return 'indeterminate';
          pos += 1; // extension label
          let sawTerminator = false;
          while (pos < content.length) {
            const subLen = content[pos++];
            if (subLen === 0) {
              sawTerminator = true;
              break;
            }
            if (pos + subLen > content.length) return 'indeterminate';
            pos += subLen;
          }
          if (!sawTerminator) return 'indeterminate';
        } else {
          return truncated ? 'indeterminate' : 'indeterminate';
        }
      }
      // Reached end of buffer without 0x3b trailer: if truncated or incomplete, never misclassify as static
      return truncated ? 'indeterminate' : frames === 1 ? 'static' : 'indeterminate';
    }
  }
  if (content.length >= 8 && content.subarray(0, 8).equals(PNG_SIGNATURE)) {
    let pos = 8;
    while (pos + 12 <= content.length) {
      const length = content.readUInt32BE(pos);
      const type = content.toString('ascii', pos + 4, pos + 8);
      if (type === 'IDAT' || type === 'IEND') return 'static';
      if (type === 'acTL' && length >= 4 && pos + 12 <= content.length) {
        return content.readUInt32BE(pos + 8) > 1 ? 'animated' : 'static';
      }
      pos += 12 + length;
    }
    return truncated ? 'indeterminate' : 'static';
  }
  if (
    content.length >= 12 &&
    content.toString('ascii', 0, 4) === 'RIFF' &&
    content.toString('ascii', 8, 12) === 'WEBP'
  ) {
    if (content.length < 30) return truncated ? 'indeterminate' : 'static';
    if (content.toString('ascii', 12, 16) === 'VP8X') {
      return (content[20] & 0x02) !== 0 ? 'animated' : 'static';
    }
    return 'static';
  }
  return 'static';
}

/**
 * O(1)-memory GIF frame scanner over an open file descriptor.
 * Scans sub-blocks using positional reads without buffering the entire file in memory.
 */
export function inspectGifAnimationFd(fd: number): ImageAnimationInspection {
  const stat = fs.fstatSync(fd);
  const fileSize = stat.size;
  if (fileSize < 13) return 'indeterminate';

  const headerBuf = Buffer.allocUnsafe(13);
  if (fs.readSync(fd, headerBuf, 0, 13, 0) < 13) return 'indeterminate';
  const sig = headerBuf.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return 'indeterminate';

  const packed = headerBuf[10];
  let pos = 13 + ((packed & 0x80) !== 0 ? 3 * (1 << ((packed & 0x07) + 1)) : 0);
  const tiny = Buffer.allocUnsafe(10);
  let frames = 0;

  const readByte = (): number | null => {
    if (pos >= fileSize) return null;
    if (fs.readSync(fd, tiny, 0, 1, pos) !== 1) return null;
    pos += 1;
    return tiny[0];
  };

  const skipSubBlocks = (): boolean => {
    while (pos < fileSize) {
      const subLen = readByte();
      if (subLen === null) return false;
      if (subLen === 0) return true;
      if (pos + subLen > fileSize) return false;
      pos += subLen;
    }
    return false;
  };

  while (pos < fileSize) {
    const introducer = readByte();
    if (introducer === null) break;
    if (introducer === 0x3b) return frames >= 2 ? 'animated' : 'static';
    if (introducer === 0x2c) {
      if (++frames >= 2) return 'animated';
      if (pos + 9 > fileSize) return 'indeterminate';
      if (fs.readSync(fd, tiny, 0, 9, pos) < 9) return 'indeterminate';
      const imgPacked = tiny[8];
      pos += 9 + ((imgPacked & 0x80) !== 0 ? 3 * (1 << ((imgPacked & 0x07) + 1)) : 0);
      if (pos >= fileSize) return 'indeterminate';
      pos += 1; // LZW minimum code size
      if (!skipSubBlocks()) return 'indeterminate';
    } else if (introducer === 0x21) {
      if (pos >= fileSize) return 'indeterminate';
      pos += 1; // extension label
      if (!skipSubBlocks()) return 'indeterminate';
    } else {
      return 'indeterminate';
    }
  }
  return frames === 1 ? 'static' : 'indeterminate';
}

export function isAnimatedImage(content: Buffer): boolean {
  return inspectImageAnimationFromBuffer(content, false) === 'animated';
}

export function documentFormatConstraint(
  format: ArtifactFormat,
  filename: string,
  operation: string,
  previewKind?: PreviewKind,
  content?: Buffer,
  imageAnimation?: ImageAnimationInspection
): string | undefined {
  const extension = path.extname(filename).toLowerCase();
  if (format === 'xlsx' && extension === '.xls' && operation !== 'structure') {
    return '編集ワーカーは OOXML の XLSX に対応します。';
  }
  if (format === 'pptx' && ['.ppt', '.odp'].includes(extension) && operation !== 'structure') {
    return '編集ワーカーは OOXML の PPTX に対応します。';
  }
  if (format === 'docx' && extension === '.doc' && operation !== 'structure') {
    return '編集ワーカーは OOXML の DOCX に対応します。';
  }
  if (format === 'media' && extension && !['.mp4', '.webm', '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.mov', '.mkv'].includes(extension) &&
      operation !== 'structure') {
    return 'このメディアコンテナは外部ワーカーの処理対象外です。';
  }
  if (format === 'media' && previewKind === 'audio' && ['render', 'render_png'].includes(operation)) {
    return '音声のみのファイルに映像フレームはありません。';
  }
  if (format === 'image' && operation === 'create' && extension && !['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
    return '画像の新規作成は PNG、JPEG、WebP に対応します。';
  }
  if (format === 'image' && (operation === 'input_edit' || operation.startsWith('image.'))) {
    const animState: ImageAnimationInspection | undefined =
      imageAnimation ?? (content ? inspectImageAnimationFromBuffer(content, false) : undefined);
    if (animState === 'animated') {
      return 'アニメーション画像（GIF / APNG / WebP）の編集は非対応です。';
    }
    if (animState === 'indeterminate') {
      return '画像のアニメーション有無を確定できなかったため編集できません。';
    }
  }
}

class DocumentFormatAdapter implements FormatAdapter {
  readonly requiresExternalWorker = true;
  readonly targetPinSupported = true;

  constructor(
    public readonly format: 'pptx' | 'docx' | 'xlsx' | 'pdf' | 'image' | 'media',
    public readonly previewKind: PreviewKind,
    public readonly directEditUiSupported: boolean
  ) {}

  getOperations(ctx: AdapterCapabilityContext): OperationCapability[] {
    const workerReady = ctx.runtimeProfile !== 'base_chatui' && ctx.sandboxAvailable;
    const metadataOnly = Boolean(
      documentFormatConstraint(this.format, ctx.filename ?? '', 'input', ctx.previewKind, ctx.content, ctx.imageAnimation)
    );
    const operations: OperationCapability[] = [
      { operation: 'view', availability: 'supported', scope: 'ui_view_only' },
      ...DOCUMENT_ACTIONS[this.format].map((operation): OperationCapability => {
        const workspaceExport = operation.startsWith('export:') && ['pptx', 'docx', 'xlsx', 'pdf'].includes(this.format);
        const scope = DIRECT_EDITOR_OPERATIONS.has(operation) || operation === 'structure' || operation === 'read_range' || workspaceExport
          ? 'mcp_and_ui' : 'mcp_only';
        const constraint = documentFormatConstraint(
          this.format,
          ctx.filename ?? '',
          operation,
          ctx.previewKind,
          ctx.content,
          ctx.imageAnimation
        );
        if (constraint) return { operation, availability: 'unsupported_by_format', scope, notes: constraint };
        const notes = LIMITED_OPERATIONS[operation];
        if (!workerReady && this.hasOfficeReadFallback(ctx.filename ?? '') && ['structure', 'read_range'].includes(operation)) {
          if (this.format === 'docx' && operation === 'structure') {
            return {
              operation,
              availability: 'partial',
              scope,
              notes: '段落・ブロック構造（blockIndex・paraId・テキスト）を取得できます。スタイル・見出し・ヘッダー/フッター・脚注の完全解析にはドキュメントランタイムが必要です。',
            };
          }
          if (this.format === 'xlsx' && operation === 'read_range') {
            return {
              operation,
              availability: 'partial',
              scope,
              notes: 'セルと保存済みの計算結果を取得できます。再計算にはドキュメントランタイムが必要です。',
            };
          }
          return { operation, availability: 'supported', scope };
        }
        if (!workerReady || metadataOnly) {
          if (operation === 'structure' && (this.format === 'image' || this.format === 'media')) {
            return { operation, availability: 'supported', scope, notes: '対象指定に使用するメタデータを取得できます。' };
          }
          if (operation === 'structure' || operation === 'verify' ||
              (operation === 'render_png' && this.format === 'image' && /\.png$/i.test(ctx.filename ?? ''))) {
            return { operation, availability: 'partial', scope, notes: operation === 'render_png'
              ? '既存の PNG を取得できます。' : operation === 'structure' && this.format === 'pptx'
                ? 'スライドの構造と編集依頼の対象を取得できます。' : 'ファイルのメタデータのみ。' };
          }
          return {
            operation, availability: 'disabled_by_resource_tier', scope, notes,
            remediation: ctx.runtimeProfile === 'base_chatui' ? 'deploy/setup-doc-runtime.sh を実行してください。'
              : 'bubblewrap サンドボックスを有効化してください。',
          };
        }
        return { operation, availability: notes ? 'partial' : 'supported', scope, notes };
      }),
    ];
    if (this.format === 'pdf') operations.push({
      operation: 'edit_body_reflow', availability: 'unsupported_by_format', scope: 'mcp_only',
      notes: 'PDF の既存本文削除・リフロー編集は形式方針により非対応です。注釈および新規オーバーレイを追加できます。',
    });
    if (this.format === 'media') operations.push({
      operation: 'create', availability: 'unsupported_by_format', scope: 'mcp_only',
      notes: '動画・音声の新規作成は非対応です。',
    });
    return operations;
  }

  private hasOfficeReadFallback(filename: string): boolean {
    return (this.format === 'xlsx' && /\.xlsx$/i.test(filename)) || (this.format === 'docx' && /\.docx$/i.test(filename));
  }

  getStructure(buffer: Buffer, meta: AdapterFileMeta): Record<string, unknown> {
    if (this.format === 'pptx' && /\.pptx$/i.test(meta.filename)) return readPptxTargets(buffer);
    if (this.format === 'image') return { format: this.format, filename: meta.filename, sizeBytes: buffer.length,
      ...readImageDimensions(buffer), sha256: sha256Buffer(buffer) };
    if (this.hasOfficeReadFallback(meta.filename)) {
      if (this.format === 'xlsx') return readXlsxWorkbookTargets(buffer);
      const maxStructureBlocks = 500;
      const { totalBlocks, blocks, paragraphs, byBlockIndex } = readDocxAllParagraphTargets(buffer, {
        start: 0,
        count: maxStructureBlocks,
      });
      return {
        format: 'docx',
        blockCount: totalBlocks,
        hasMore: blocks.length < totalBlocks,
        blocks: blocks.map((b) => {
          const p = byBlockIndex.get(b.blockIndex);
          return {
            blockIndex: b.blockIndex,
            type: b.type,
            text: b.text,
            ...(p?.paraId ? { paraId: p.paraId } : {}),
          };
        }),
        paragraphs: paragraphs.slice(0, maxStructureBlocks).map((p) => ({
          blockIndex: p.blockIndex,
          ...(p.paraId ? { paraId: p.paraId } : {}),
          text: p.text,
          fingerprint: p.fingerprint,
          occurrenceIndex: p.occurrenceIndex,
          duplicateCount: p.duplicateCount,
        })),
      };
    }
    return {
      format: this.format,
      filename: meta.filename,
      sizeBytes: buffer.length,
      sha256: sha256Buffer(buffer),
    };
  }

  readRange(buffer: Buffer, range: Record<string, unknown>, meta: AdapterFileMeta): Record<string, unknown> {
    const isTargetMeta = range.targetMetadata === true || range.targetMetadata === 'true';
    if (this.format === 'pptx' && isTargetMeta && typeof range.part === 'string') {
      return readPptxSlideTargets(buffer, range.part);
    }
    if (this.format === 'docx' && range.targetBlockIndex !== undefined) {
      const index = Number(range.targetBlockIndex);
      return { target: Number.isSafeInteger(index) && index >= 0 ? readDocxParagraphTarget(buffer, index) : null };
    }
    if (this.format === 'image' && isTargetMeta) {
      const dimensions = readImageDimensions(buffer);
      const geometry: TargetSelector = { ...range, kind: String(range.kind ?? '') };
      return { target: dimensions ? describeImageRegion(geometry, dimensions, sha256Buffer(buffer)) : null };
    }
    if (this.format === 'xlsx' && isTargetMeta) {
      const sheetSel = String(range.sheetId ?? range.sheetName ?? range.sheetPart ?? '');
      if (range.axis === 'row' || range.axis === 'col') {
        return { target: readXlsxRowColTarget(buffer, sheetSel, range.axis, Number(range.start), Number(range.end)) };
      }
      if (typeof range.rangeA1 === 'string') {
        return { target: readXlsxRangeTarget(buffer, sheetSel, range.rangeA1) };
      }
      return { target: readXlsxSheetTarget(buffer, sheetSel) };
    }
    if (this.hasOfficeReadFallback(meta.filename)) {
      if (this.format === 'docx') {
        const start = Number(range.start ?? 0), count = Number(range.count ?? 50);
        if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) || count < 1 || count > 100) {
          throw new ArtifactError('INVALID_INPUT', '文書の読取範囲が無効です。', 400);
        }
        const { totalBlocks, blocks, byBlockIndex } = readDocxAllParagraphTargets(buffer, { start, count });
        if (start > totalBlocks) throw new ArtifactError('INVALID_INPUT', '文書の読取範囲が無効です。', 400);
        return {
          start,
          blockCount: totalBlocks,
          blocks: blocks.map((b) => {
            const p = byBlockIndex.get(b.blockIndex);
            return p?.paraId ? { ...b, paraId: p.paraId } : b;
          }),
          hasMore: start + count < totalBlocks,
        };
      }
      const sheetId = String(range.sheetId ?? range.sheetName ?? range.sheetPart ?? readXlsxWorkbookTargets(buffer).sheets[0].id);
      if (typeof range.gridSearch === 'string') {
        return searchXlsxRange(buffer, sheetId, range.gridSearch, Number(range.afterRow ?? -1), Number(range.afterCol ?? -1));
      }
      const a1 = String(range.rangeA1 ?? 'A1');
      const bounds = parseA1Range(a1);
      if (!bounds || (bounds.row1 - bounds.row0 + 1) * (bounds.col1 - bounds.col0 + 1) > 1000) {
        throw new ArtifactError('INVALID_INPUT', '1,000 セル以下の有効な範囲を指定してください。', 400);
      }
      const result = readXlsxRangeTarget(buffer, sheetId, a1);
      if (!result) throw new ArtifactError('INVALID_INPUT', 'シートが見つかりません。', 400);
      return { sheetId: result.sheetId, rangeA1: result.rangeA1, cells: result.cells.map(({ hasCachedValue, ...cell }) => {
        if (cell.formula === undefined) return cell;
        const hasCache = hasCachedValue === true && (cell.type === 'str' || cell.value !== '');
        const formulaStatus = cell.type === 'e' && hasCache
          ? 'error_formula'
          : hasCache
            ? 'cached_existing'
            : 'unevaluated_unsupported';
        return { ...cell, value: hasCache ? cell.value : null, formulaStatus };
      }) };
    }
    if (this.format === 'pdf' && isTargetMeta && range.pageIndex !== undefined) {
      const pageIndex = Number(range.pageIndex);
      let rectPt: [number, number, number, number] | undefined;
      if (range.rectPt !== undefined) {
        let parsed: unknown = range.rectPt;
        try {
          if (typeof parsed === 'string') parsed = JSON.parse(parsed);
        } catch {
          parsed = undefined;
        }
        if (!Array.isArray(parsed) || parsed.length !== 4 ||
            !parsed.every((n) => typeof n === 'number' && Number.isFinite(n))) {
          throw new ArtifactError('INVALID_INPUT', 'PDF の領域は 4 個の有限な座標で指定してください。', 400);
        }
        rectPt = [parsed[0], parsed[1], parsed[2], parsed[3]];
      } else if (range.xPt !== undefined && range.yPt !== undefined) {
        const x = Number(range.xPt), y = Number(range.yPt);
        if (Number.isFinite(x) && Number.isFinite(y)) rectPt = [x, y, 0, 0];
      }
      const target = Number.isInteger(pageIndex) && pageIndex >= 0 ? readPdfPageTarget(buffer, pageIndex, rectPt) : null;
      return { target };
    }
    throw unsupportedOperationError(
      'read_range',
      'disabled_by_resource_tier',
      `Structured range reading for '${this.format}' requires the document worker runtime.`
    );
  }

  applyOperations(_buffer: Buffer, operations: AdapterOperation[], _meta: AdapterFileMeta): AdapterEditResult {
    const opName = operations[0]?.op ?? 'edit';
    if (this.format === 'pdf' && [
      'delete_text', 'reflow_text', 'edit_body_reflow',
      'pdf.delete_text', 'pdf.reflow_text', 'pdf.edit_body_reflow',
    ].includes(opName)) {
      throw unsupportedOperationError(
        opName,
        'unsupported_by_format',
        'PDF existing body text deletion/reflow is not supported by format policy.'
      );
    }
    throw unsupportedOperationError(
      opName,
      'disabled_by_resource_tier',
      `Editing '${this.format}' requires the external document worker runtime.`
    );
  }

  verify(buffer: Buffer, _meta: AdapterFileMeta): AdapterVerifyResult {
    return { ok: buffer.length > 0, coverage: 'partial', issues: [],
      checks: [{ id: 'document_validation', status: 'unverified', evidence: 'Document runtime unavailable; byte metadata only.' }],
      metrics: { sizeBytes: buffer.length, sha256: sha256Buffer(buffer) } };
  }

  /**
   * Strict content-fingerprint verification for PIN-02 cases across rich formats
   * (same-dimension image replacement, same-page-count PDF page swap, same-structure XLSX value/order change,
   *  same-ID element replacement, media hash change).
   */
  resolveTarget(buffer: Buffer, selector: TargetSelector, meta: AdapterFileMeta): TargetResolutionResult {
    if (!selectorMatchesRegisteredFormat(selector.kind, this.format)) {
      return { status: 'needs_review', reason: 'unsupported_selector_kind' };
    }
    const resolver = DOCUMENT_TARGET_RESOLVERS[selector.kind as TargetSelectorKind];
    if (!resolver) {
      return { status: 'needs_review', reason: 'unsupported_selector_kind' };
    }
    return resolver(buffer, selector, meta);
  }
}

type TargetResolverFn = (buffer: Buffer, selector: TargetSelector, meta: AdapterFileMeta) => TargetResolutionResult;

function resolveImageTarget(buffer: Buffer, selector: TargetSelector): TargetResolutionResult {
  const sha256 = sha256Buffer(buffer);
  if (selector.expectedImageSha256 !== sha256) return { status: 'needs_review', reason: 'image_content_changed' };
  const dimensions = readImageDimensions(buffer);
  if (!dimensions || dimensions.widthPx !== selector.expectedWidthPx || dimensions.heightPx !== selector.expectedHeightPx) {
    return { status: 'needs_review', reason: 'image_dimensions_changed' };
  }
  const target = describeImageRegion(selector, dimensions, sha256);
  if (!target || target.expectedRegionSha256 !== selector.expectedRegionSha256) {
    return { status: 'needs_review', reason: 'image_region_changed' };
  }
  return { status: 'resolved', resolvedCoords: { region: target.region } };
}

function resolveMediaTarget(buffer: Buffer, selector: TargetSelector, meta: AdapterFileMeta): TargetResolutionResult {
  const duration = meta.mediaDurationSeconds;
  if (selector.expectedMediaSha256 !== sha256Buffer(buffer)) {
    return { status: 'needs_review', reason: 'media_content_changed' };
  }
  const { startSec, endSec } = selector;
  if (duration === undefined || duration !== selector.expectedDurationSec ||
      typeof startSec !== 'number' || typeof endSec !== 'number' || startSec < 0 || endSec > duration || endSec <= startSec) {
    return { status: 'needs_review', reason: 'media_duration_changed' };
  }
  return { status: 'resolved', resolvedCoords: { startSec, endSec } };
}

function resolvePdfTarget(buffer: Buffer, selector: TargetSelector): TargetResolutionResult {
  const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  const pageIndex = Number(selector.pageIndex);
  const expectedPageCount = Number(selector.expectedPageCount);
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || !Number.isInteger(expectedPageCount) || expectedPageCount <= 0) {
    return { status: 'stale', reason: 'invalid_page_selection' };
  }
  const doc = inspectPdfDocument(buffer, pageIndex);
  if (!doc) return { status: 'needs_review', reason: 'pdf_page_content_changed' };
  if (expectedPageCount !== doc.pageCount) {
    return { status: 'needs_review', reason: 'pdf_page_count_changed' };
  }
  if (pageIndex >= doc.pageCount) {
    return { status: 'stale', reason: 'invalid_page_selection' };
  }
  const page = doc.pages[0];
  if (!hex64(selector.expectedPageContentHash) || selector.expectedPageContentHash !== page.pageContentHash) {
    return { status: 'needs_review', reason: 'pdf_page_content_changed' };
  }

  if (selector.kind === 'pdf_page') {
    return {
      status: 'resolved',
      resolvedCoords: { pageIndex, widthPt: page.widthPt, heightPt: page.heightPt, rotate: page.rotate, wholePage: true },
      resolvedSnippet: page.text,
    };
  }

  const coords = selector.kind === 'pdf_pin' ? [selector.xPt, selector.yPt] : selector.rectPt;
  if (
    !hex64(selector.expectedRegionDigest) ||
    !Array.isArray(coords) ||
    coords.length !== (selector.kind === 'pdf_pin' ? 2 : 4) ||
    !coords.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
  ) {
    return { status: 'stale', reason: 'invalid_page_selection' };
  }
  const rectangle: [number, number, number, number] =
    selector.kind === 'pdf_pin'
      ? [coords[0], coords[1], 0, 0]
      : [coords[0], coords[1], coords[2], coords[3]];
  if (selector.kind === 'pdf_region' && (rectangle[2] <= 0 || rectangle[3] <= 0)) {
    return { status: 'stale', reason: 'invalid_page_selection' };
  }
  if (!pdfRectInPage(page, rectangle)) return { status: 'needs_review', reason: 'pdf_region_out_of_bounds' };
  const actualDigest = computePdfRegionDigest(page, rectangle);
  if (actualDigest !== selector.expectedRegionDigest) {
    return { status: 'needs_review', reason: 'pdf_region_digest_changed' };
  }
  return {
    status: 'resolved',
    resolvedCoords: {
      pageIndex, rectPt: rectangle, widthPt: page.widthPt, heightPt: page.heightPt, rotate: page.rotate,
      ...(selector.kind === 'pdf_pin' ? { xPt: rectangle[0], yPt: rectangle[1] } : {}),
    },
    resolvedSnippet: page.text,
  };
}

function resolveXlsxSheetTarget(buffer: Buffer, selector: TargetSelector): TargetResolutionResult {
  const sheetId = selector.sheetId == null ? null : String(selector.sheetId);
  const expectedStructHash =
    typeof selector.expectedSheetStructHash === 'string' && selector.expectedSheetStructHash
      ? selector.expectedSheetStructHash
      : null;
  if (!sheetId || !expectedStructHash || !isSha256(selector.expectedSheetContentHash)) {
    return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
  }
  try {
    const wb = readXlsxWorkbookTargets(buffer);
    const sheetExists = wb.sheets.some((s) => s.id === sheetId || s.name === sheetId || s.part === sheetId);
    if (!sheetExists) return { status: 'stale', reason: 'sheet_not_found' };
    const target = readXlsxSheetTarget(buffer, sheetId);
    if (!target) return { status: 'stale', reason: 'sheet_not_found' };
    if (target.expectedSheetStructHash !== expectedStructHash ||
        target.expectedSheetContentHash !== selector.expectedSheetContentHash) {
      return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
    }
    return {
      status: 'resolved',
      resolvedRange: { sheetId: target.sheetId, sheetName: target.sheetName },
      resolvedSnippet: target.sheetName,
    };
  } catch {
    return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
  }
}

function resolveXlsxRowColTarget(buffer: Buffer, selector: TargetSelector): TargetResolutionResult {
  const sheetId = selector.sheetId == null ? null : String(selector.sheetId);
  const expectedStructHash =
    typeof selector.expectedSheetStructHash === 'string' && selector.expectedSheetStructHash
      ? selector.expectedSheetStructHash
      : null;
  const axis = selector.axis === 'row' || selector.axis === 'col' ? selector.axis : null;
  const { start, end, expectedRangeValuesHash } = selector;
  if (!sheetId || !axis || typeof start !== 'number' || typeof end !== 'number' ||
      !expectedStructHash || !isSha256(expectedRangeValuesHash)) {
    return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
  }
  try {
    const wb = readXlsxWorkbookTargets(buffer);
    const sheetExists = wb.sheets.some((s) => s.id === sheetId || s.name === sheetId || s.part === sheetId);
    if (!sheetExists) return { status: 'stale', reason: 'sheet_not_found' };
    const target = readXlsxRowColTarget(buffer, sheetId, axis, start, end);
    if (!target) return { status: 'stale', reason: 'invalid_range' };
    if (target.expectedSheetStructHash !== expectedStructHash || target.expectedRangeValuesHash !== expectedRangeValuesHash) {
      return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
    }
    return {
      status: 'resolved',
      resolvedRange: { sheetId: target.sheetId, sheetName: target.sheetName, axis: target.axis, start: target.start, end: target.end, targetContextHash: target.targetContextHash },
      resolvedSnippet: target.snippet,
    };
  } catch {
    return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
  }
}

function resolveXlsxRangeTarget(buffer: Buffer, selector: TargetSelector): TargetResolutionResult {
  const sheetId = selector.sheetId == null ? null : String(selector.sheetId);
  const expectedStructHash =
    typeof selector.expectedSheetStructHash === 'string' && selector.expectedSheetStructHash
      ? selector.expectedSheetStructHash
      : null;
  const rangeA1 = typeof selector.rangeA1 === 'string' && selector.rangeA1 ? selector.rangeA1 : null;
  const expectedValuesHash =
    typeof selector.expectedRangeValuesHash === 'string' && selector.expectedRangeValuesHash
      ? selector.expectedRangeValuesHash
      : null;
  const expectedOrderKeysHash =
    typeof selector.expectedOrderKeysHash === 'string' && selector.expectedOrderKeysHash
      ? selector.expectedOrderKeysHash
      : null;
  if (!sheetId || !rangeA1 || !expectedStructHash || !expectedValuesHash) {
    return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
  }
  try {
    const wb = readXlsxWorkbookTargets(buffer);
    const sheetExists = wb.sheets.some((s) => s.id === sheetId || s.name === sheetId || s.part === sheetId);
    if (!sheetExists) return { status: 'stale', reason: 'sheet_not_found' };
    const target = readXlsxRangeTarget(buffer, sheetId, rangeA1);
    if (!target) return { status: 'stale', reason: 'invalid_range' };
    if (target.expectedSheetStructHash !== expectedStructHash) {
      return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
    }
    if (target.expectedRangeValuesHash !== expectedValuesHash) {
      return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
    }
    if (expectedOrderKeysHash && target.expectedOrderKeysHash !== expectedOrderKeysHash) {
      return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
    }
    return {
      status: 'resolved',
      resolvedRange: { sheetId: target.sheetId, sheetName: target.sheetName, rangeA1: target.rangeA1, targetContextHash: target.targetContextHash },
      resolvedSnippet: target.snippet,
    };
  } catch {
    return { status: 'needs_review', reason: 'TARGET_CONTENT_DRIFT' };
  }
}

function resolvePptxTarget(buffer: Buffer, selector: TargetSelector): TargetResolutionResult {
  try {
    const { slides, slideSize } = readPptxTargets(buffer);
    const matchingSlides = slides.filter(slide => slide.id === String(selector.slideId));
    if (matchingSlides.length > 1) return { status: 'needs_review', reason: 'ambiguous_slide_id' };
    const pageIndex = slides.indexOf(matchingSlides[0]);
    const slide = slides[pageIndex];
    if (!slide) return { status: 'stale', reason: 'slide_not_found' };
    const metadata = readPptxSlideTargets(buffer, slide.part);
    const element = selector.kind === 'pptx_element'
      ? metadata.shapes.filter(shape => shape.id === String(selector.shapeId) &&
        JSON.stringify(shape.groupPath) === JSON.stringify(selector.groupPath ?? []))
      : null;
    const fingerprint = element ? (element.length === 1 ? element[0].fingerprint : null) : metadata.slideHash;
    const expected = element ? selector.expectedElementFingerprint : selector.expectedSlideHash;
    let slideCoords: Record<string, unknown> = {
      pageIndex,
      ...(selector.kind === 'pptx_slide' || selector.kind === 'pptx_region' ? slideSize : undefined),
      ...(selector.kind === 'pptx_slide' && selector.pointPt === undefined ? { wholePage: true } : undefined),
    };
    if (selector.kind === 'pptx_slide' && selector.pointPt !== undefined) {
      const { xPt, yPt, widthPt, heightPt } = selector.pointPt as Record<string, number>;
      if (!slideSize || widthPt !== slideSize.widthPt || heightPt !== slideSize.heightPt ||
          !Number.isFinite(xPt) || !Number.isFinite(yPt) || xPt < 0 || yPt < 0 || xPt > widthPt || yPt > heightPt) {
        return { status: 'needs_review', reason: 'slide_point_out_of_bounds' };
      }
      const point = { xPt, yPt, widthPt, heightPt };
      slideCoords = { pageIndex, unit: 'pt', ...point, region: pointRegionPt(point) };
    }
    if (selector.kind === 'pptx_region') {
      const rect = selector.rectPt;
      if (!slideSize || !Array.isArray(rect) || rect.length !== 4 ||
          !rect.every(v => typeof v === 'number' && Number.isFinite(v))) {
        return { status: 'needs_review', reason: 'slide_region_out_of_bounds' };
      }
      const [x, y, w, h] = rect as [number, number, number, number];
      if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > slideSize.widthPt + 0.01 || y + h > slideSize.heightPt + 0.01) {
        return { status: 'needs_review', reason: 'slide_region_out_of_bounds' };
      }
      slideCoords = {
        pageIndex,
        unit: 'pt',
        rectPt: [x, y, w, h],
        widthPt: slideSize.widthPt,
        heightPt: slideSize.heightPt,
        region: { x, y, width: w, height: h, unit: 'pt' as const },
      };
    }
    if (!fingerprint || fingerprint !== expected) {
      return { status: 'needs_review', reason: 'element_fingerprint_changed' };
    }
    if (element) {
      const b = element[0].boundsPt;
      if (
        !b ||
        !slideSize ||
        ![b.x, b.y, b.width, b.height].every(Number.isFinite) ||
        b.width < 0 ||
        b.height < 0 ||
        (b.width === 0 && b.height === 0)
      ) {
        return { status: 'needs_review', reason: 'element_bounds_unavailable' };
      }
      return {
        status: 'resolved',
        resolvedRange: { selector },
        resolvedCoords: {
          pageIndex,
          ...(metadata.shapes.filter(shape => shape.id === element[0].id).length === 1
            ? { shapeId: Number(element[0].id) }
            : {}),
          unit: 'pt',
          widthPt: slideSize.widthPt,
          heightPt: slideSize.heightPt,
          rectPt: [b.x, b.y, b.width, b.height],
        },
        resolvedSnippet: element[0].text,
      };
    }
    return {
      status: 'resolved',
      resolvedRange: { selector },
      resolvedCoords: slideCoords,
      resolvedSnippet: metadata.shapes.map(shape => shape.text).filter(Boolean).join('\n'),
    };
  } catch {
    return { status: 'needs_review', reason: 'target_structure_unavailable' };
  }
}

function resolveDocxParagraphTarget(buffer: Buffer, selector: TargetSelector): TargetResolutionResult {
  const expectedBlockHash =
    typeof selector.expectedBlockHash === 'string' && selector.expectedBlockHash
      ? selector.expectedBlockHash
      : null;
  const paraId = typeof selector.paraId === 'string' && selector.paraId ? selector.paraId : null;
  const hasBlockIndex = selector.blockIndex !== undefined && selector.blockIndex !== null;
  const blockIndex = hasBlockIndex ? Number(selector.blockIndex) : -1;
  if (!expectedBlockHash) {
    return { status: 'needs_review', reason: 'element_fingerprint_changed' };
  }
  if (!paraId && (!hasBlockIndex || !Number.isInteger(blockIndex) || blockIndex < 0)) {
    return { status: 'needs_review', reason: 'element_fingerprint_changed' };
  }
  try {
    const { paragraphs, byBlockIndex } = readDocxAllParagraphTargets(buffer);
    const paragraphResult = (match: (typeof paragraphs)[number]): TargetResolutionResult => {
      const index = paragraphs.indexOf(match);
      return {
        status: 'resolved',
        resolvedRange: { selector, resolvedBlockIndex: match.blockIndex },
        resolvedSnippet: match.text,
        surroundingContext: paragraphs.slice(Math.max(0, index - 2), index).map(p => p.text).join('\n') +
          '\n---\n' + paragraphs.slice(index + 1, index + 3).map(p => p.text).join('\n'),
      };
    };

    if (paraId) {
      const byId = paragraphs.filter((p) => p.paraId === paraId);
      if (byId.length === 0) return { status: 'stale', reason: 'word_block_not_found' };
      if (byId.length > 1) return { status: 'needs_review', reason: 'ambiguous_para_id' };
      const match = byId[0];
      if (match.fingerprint !== expectedBlockHash) {
        return { status: 'needs_review', reason: 'element_fingerprint_changed' };
      }
      return paragraphResult(match);
    }

    const matches = paragraphs.filter((p) => p.fingerprint === expectedBlockHash);
    if (!matches.length) {
      return byBlockIndex.has(blockIndex)
        ? { status: 'needs_review', reason: 'element_fingerprint_changed' }
        : { status: 'stale', reason: 'word_block_not_found' };
    }

    const { contextBeforeHash, contextAfterHash, duplicateCount, occurrenceIndex } = selector;
    if (!isSha256(contextBeforeHash) || !isSha256(contextAfterHash)) {
      return { status: 'needs_review', reason: 'invalid_context_hash' };
    }
    const contextual = matches.filter(p =>
      p.contextBeforeHash === contextBeforeHash && p.contextAfterHash === contextAfterHash);
    const match = contextual.length === 1 ? contextual[0] : undefined;
    if (!match || (duplicateCount !== undefined && duplicateCount !== matches.length) ||
        (occurrenceIndex !== undefined && occurrenceIndex !== match.occurrenceIndex) ||
        (matches.length > 1 && match.blockIndex !== blockIndex)) {
      return { status: 'needs_review', reason: 'ambiguous_duplicate_paragraph' };
    }
    return paragraphResult(match);
  } catch {
    return { status: 'needs_review', reason: 'target_structure_unavailable' };
  }
}

/**
 * Registered target-resolution handlers for `DocumentFormatAdapter` formats,
 * keyed directly by canonical `TargetSelectorKind` (§5.2).
 */
export const DOCUMENT_TARGET_RESOLVERS: Partial<Record<TargetSelectorKind, TargetResolverFn>> = {
  image_pin: resolveImageTarget,
  image_rect: resolveImageTarget,
  video_time_range: resolveMediaTarget,
  audio_time_range: resolveMediaTarget,
  pdf_page: resolvePdfTarget,
  pdf_pin: resolvePdfTarget,
  pdf_region: resolvePdfTarget,
  xlsx_sheet: resolveXlsxSheetTarget,
  xlsx_row_col: resolveXlsxRowColTarget,
  xlsx_range: resolveXlsxRangeTarget,
  pptx_slide: resolvePptxTarget,
  pptx_element: resolvePptxTarget,
  pptx_region: resolvePptxTarget,
  docx_paragraph: resolveDocxParagraphTarget,
};

export function detectArtifactFormat(filename: string, previewKind: PreviewKind): ArtifactFormat {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.xlsx' || ext === '.xls') return 'xlsx';
  if (ext === '.csv' || ext === '.tsv') return 'csv';
  if (previewKind === 'table') return ext === '.xlsx' ? 'xlsx' : 'csv';
  if (previewKind === 'pptx') return 'pptx';
  if (previewKind === 'docx') return 'docx';
  if (previewKind === 'pdf') return 'pdf';
  if (previewKind === 'image') return 'image';
  if (previewKind === 'svg') return 'svg';
  if (previewKind === 'html') return 'html';
  if (previewKind === 'markdown') return 'markdown';
  if (previewKind === 'code') return 'code';
  if (previewKind === 'diff') return 'diff';
  if (previewKind === 'mermaid') return 'mermaid';
  if (previewKind === 'audio' || previewKind === 'video') return 'media';
  return 'binary';
}

export class FormatAdapterRegistry {
  private readonly adapters = new Map<ArtifactFormat, FormatAdapter>();

  constructor() {
    // Basic 8 Pure-JS adapters (always available even in Base ChatUI without bwrap)
    const coreAdapters: FormatAdapter[] = [
      new CsvAdapter(),
      new SvgAdapter(),
      new HtmlAdapter(),
      new MarkdownAdapter(),
      new CodeAdapter(),
      new DiffAdapter(),
      new MermaidAdapter(),
      new BinaryAdapter(),
      new DocumentFormatAdapter('pptx', 'pptx', true),
      new DocumentFormatAdapter('docx', 'docx', true),
      new DocumentFormatAdapter('xlsx', 'table', true),
      new DocumentFormatAdapter('pdf', 'pdf', false),
      new DocumentFormatAdapter('image', 'image', true),
      new DocumentFormatAdapter('media', 'video', true),
    ];
    for (const adapter of coreAdapters) {
      this.adapters.set(adapter.format, adapter);
    }
  }

  register(adapter: FormatAdapter): void {
    this.adapters.set(adapter.format, adapter);
  }

  getByFormat(format: ArtifactFormat): FormatAdapter {
    return this.adapters.get(format) ?? this.adapters.get('binary')!;
  }

  resolve(filename: string, previewKind: PreviewKind): FormatAdapter {
    const format = detectArtifactFormat(filename, previewKind);
    return this.getByFormat(format);
  }

  getRegisteredTargetBinding(kind: TargetSelectorKind) {
    const registration = getSelectorRegistration(kind);
    if (!registration || registration.format === 'rich_block') return null;
    const adapter = this.getByFormat(registration.format as ArtifactFormat);
    const hasResolver = adapter instanceof DocumentFormatAdapter
      ? Boolean(DOCUMENT_TARGET_RESOLVERS[kind])
      : adapter.targetPinSupported;
    return {
      registration,
      adapter,
      inspection: registration.inspection,
      hasResolver,
    };
  }

  buildCapabilitiesResponse(params: {
    filename: string;
    previewKind: PreviewKind;
    runtimeProfile: RuntimeProfile;
    sandboxIsolation: SandboxIsolationKind;
    stagingIsolation: StagingIsolationKind;
    content?: Buffer;
    imageAnimation?: ImageAnimationInspection;
  }): ArtifactCapabilitiesResponse {
    const adapter = this.resolve(params.filename, params.previewKind);
    const directEditSupported =
      adapter.directEditUiSupported &&
      !documentFormatConstraint(adapter.format, params.filename, 'input', params.previewKind, params.content, params.imageAnimation) &&
      !documentFormatConstraint(adapter.format, params.filename, 'input_edit', params.previewKind, params.content, params.imageAnimation) &&
      (!adapter.requiresExternalWorker || (params.runtimeProfile !== 'base_chatui' && params.sandboxIsolation !== 'sandbox_required_blocked'));
    const supported = adapter.targetPinSupported
      ? selectorsForFormat(adapter.format, params.filename, params.previewKind)
      : [];
    const selectorOperations = supported.map((kind): OperationCapability => ({
      operation: 'target_pin:' + kind,
      availability: 'supported',
      scope: selectorHasDirectUi(kind) ? 'mcp_and_ui' : 'mcp_only',
    }));
    const operations = adapter.getOperations({
      runtimeProfile: params.runtimeProfile,
      filename: params.filename,
      previewKind: params.previewKind,
      sandboxAvailable: params.sandboxIsolation !== 'sandbox_required_blocked',
      strictSandbox: params.sandboxIsolation === 'bwrap',
      content: params.content,
      imageAnimation: params.imageAnimation,
    }).filter(entry => entry.operation !== 'target_pin' || !adapter.targetPinSupported);
    if (adapter.targetPinSupported) {
      operations.push({
        operation: 'target_pin',
        availability: supported.length > 0 ? 'supported' : 'unsupported_by_format',
        scope: supported.some(selectorHasDirectUi) ? 'mcp_and_ui' : 'mcp_only',
      }, ...selectorOperations);
    }
    return {
      format: adapter.format,
      previewKind: params.previewKind,
      runtimeProfile: params.runtimeProfile,
      sandboxIsolation: params.sandboxIsolation,
      stagingIsolation: params.stagingIsolation,
      directEditUiSupported: directEditSupported,
      targetPinSupported: supported.length > 0,
      operations,
    };
  }
}
