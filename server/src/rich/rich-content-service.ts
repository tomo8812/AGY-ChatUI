import crypto from 'node:crypto';
import {
  sanitizeLegacyRichDocument,
  type RichBindingState,
  type RichBlockRecord,
  type RichDocumentV1,
  type RichStateValue,
} from '../../../shared/rich-schema.js';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/database.js';
import type { SyncHub } from '../sync/hub.js';
import type { ArtifactRecord } from '../types.js';
import { validateDeclaredFormatFilename } from '../files/workspace.js';
import { RICH_PERMITTED_FUNCTIONS } from './rich-expr-evaluator.js';
import {
  RICH_LIMITS,
  validateRichDocument,
  mergeRichState,
  compileRichDynamicPlan,
  evaluateRichDynamicState,
  validateSafeFilename,
  type RichValidationResult,
} from './rich-validator.js';

export class RichContentError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  constructor(code: string, message: string, statusCode = 400, details?: unknown) {
    super(message);
    this.name = 'RichContentError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface RichArtifactSaveGateway {
  createArtifact(params: {
    userId: string;
    scopeKind: 'chat';
    chatId: string;
    relPath: string;
    mimeType?: string | null;
    content: Buffer;
    actorKind: 'user' | 'ai' | 'system';
    actorId?: string | null;
    idempotencyKey?: string;
    operationSummary?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; noOp?: boolean }>;
}

export class RichContentService {
  private readonly hasLegacySizeBytesColumn: boolean;

  constructor(
    private readonly config: AppConfig,
    private readonly db: AppDatabase,
    private readonly hub: SyncHub,
    private readonly artifactGateway?: RichArtifactSaveGateway
  ) {
    const cols = this.db.db.prepare('PRAGMA table_info(rich_blocks)').all() as Array<{ name: string }>;
    this.hasLegacySizeBytesColumn = cols.some((c) => c.name === 'size_bytes');
  }

  getCapabilities() {
    return {
      schemaVersion: 1,
      runtimeMode: 'pure_js',
      requiresBwrap: false,
      limits: RICH_LIMITS,
      permittedFunctions: [...RICH_PERMITTED_FUNCTIONS],
      nodeTypes: {
        layout: [
          'stack',
          'grid',
          'columns',
          'container',
          'card',
          'divider',
          'spacer',
          'scroll_area',
          'carousel',
          'responsive_box',
        ],
        display: [
          'text',
          'caption',
          'note',
          'quote',
          'emphasis',
          'heading',
          'markdown',
          'icon',
          'badge',
          'status',
          'stat',
          'kpi_card',
          'progress',
          'list',
          'checklist',
          'steps',
          'timeline',
          'data_table',
          'source_attribution',
        ],
        diagram: ['mermaid', 'svg_scene', 'node_edge_diagram'],
        chart: ['chart'],
        control: [
          'button',
          'clickable',
          'selectable_card',
          'text_input',
          'textarea',
          'number_input',
          'slider',
          'checkbox',
          'toggle',
          'radio_group',
          'select',
          'segmented',
          'date_input',
          'tabs',
          'collapsible',
          'popover',
          'tooltip',
          'form',
        ],
        mediaDoc: ['editable_draft', 'code_block', 'diff_block', 'math_block', 'media_asset'],
      },
      stateActions: ['set_state', 'toggle_state', 'increment_state', 'reset_state'],
      sideEffectActions: [
        'copy_text',
        'open_external_url',
        'open_artifact',
        'save_to_artifact',
        'submit_to_chat',
      ],
    };
  }

  getAuthorizedArtifactIds(userId: string, chatId: string): Set<string> {
    const list = this.db.listArtifactsForChat(userId, chatId);
    return new Set(list.map((a) => a.id));
  }

  private assertChatOwner(userId: string, chatId: string): void {
    const chat = this.db.getChat(userId, chatId);
    if (!chat) {
      throw new RichContentError('NOT_FOUND', 'チャットが見つからないかアクセス権がありません。', 404);
    }
  }

  validateDocument(userId: string, chatId: string | null, document: unknown): RichValidationResult {
    let authorizedArtifactIds: Set<string> | undefined;
    if (chatId) {
      this.assertChatOwner(userId, chatId);
      authorizedArtifactIds = this.getAuthorizedArtifactIds(userId, chatId);
    }
    return validateRichDocument(document, { authorizedArtifactIds });
  }

  createBlock(params: {
    userId: string;
    chatId: string;
    document: unknown;
    title?: string;
    actorKind?: 'user' | 'ai' | 'system';
    actorId?: string | null;
    tentativeMessageId?: string | null;
    runId?: string | null;
    operationSummary?: string;
  }): { block: RichBlockRecord; referenceUrl: string; validation: RichValidationResult } {
    this.assertChatOwner(params.userId, params.chatId);
    const authorizedArtifactIds = this.getAuthorizedArtifactIds(params.userId, params.chatId);
    const validation = validateRichDocument(params.document, { authorizedArtifactIds });
    if (!validation.valid) {
      throw new RichContentError(
        validation.primaryErrorCode ?? 'RICH_VALIDATION_FAILED',
        validation.issues[0]?.message ?? 'Rich document validation failed.',
        validation.statusCode,
        { issues: validation.issues }
      );
    }

    const doc = params.document as RichDocumentV1;
    const docJson = JSON.stringify(doc);

    const id = crypto.randomUUID();
    const now = Date.now();
    const title =
      params.title?.trim() ||
      (typeof doc.title === 'string' ? doc.title.trim() : '') ||
      '';

    // Strict 2-layer binding invariant: confirmed_message_id is ALWAYS NULL on creation
    // and messages.rich_block_ids_json is NEVER modified here.
    let tentativeMessageId: string | null = null;
    let bindingState: RichBindingState = 'unattached';
    if (params.tentativeMessageId) {
      const msg = this.db.getMessage(params.userId, params.tentativeMessageId);
      if (msg && msg.chatId === params.chatId) {
        tentativeMessageId = msg.id;
        bindingState = 'tentative_sole_turn';
      }
    }

    let envelope;
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      const seqRow = this.db.db
        .prepare('SELECT COALESCE(MAX(created_seq), 0) AS max_seq FROM rich_blocks WHERE chat_id = ?')
        .get(params.chatId) as { max_seq: number };
      const createdSeq = Number(seqRow.max_seq) + 1;

      if (this.hasLegacySizeBytesColumn) {
        const sizeBytes = Buffer.byteLength(docJson, 'utf8');
        this.db.db
          .prepare(
            `INSERT INTO rich_blocks (
               id, user_id, chat_id, confirmed_message_id, tentative_message_id, run_id, tool_call_id,
               binding_state, created_seq, schema_version, title, document_json,
               ui_state_snapshot_json, referenced_artifact_ids_json, size_bytes, created_at, updated_at
             ) VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
          )
          .run(
            id,
            params.userId,
            params.chatId,
            tentativeMessageId,
            params.runId ?? null,
            bindingState,
            createdSeq,
            doc.schemaVersion,
            title,
            docJson,
            JSON.stringify(validation.referencedArtifactIds),
            sizeBytes,
            now,
            now
          );
      } else {
        this.db.db
          .prepare(
            `INSERT INTO rich_blocks (
               id, user_id, chat_id, confirmed_message_id, tentative_message_id, run_id, tool_call_id,
               binding_state, created_seq, schema_version, title, document_json,
               ui_state_snapshot_json, referenced_artifact_ids_json, created_at, updated_at
             ) VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
          )
          .run(
            id,
            params.userId,
            params.chatId,
            tentativeMessageId,
            params.runId ?? null,
            bindingState,
            createdSeq,
            doc.schemaVersion,
            title,
            docJson,
            JSON.stringify(validation.referencedArtifactIds),
            now,
            now
          );
      }

      const block = this.getBlockInternal(id)!;
      envelope = this.db.insertSyncEventInTx({
        userId: params.userId,
        eventId: crypto.randomUUID(),
        type: 'rich_block.created',
        chatId: params.chatId,
        runId: params.runId ?? null,
        payload: { block },
        createdAt: now,
      });

      this.db.db.exec('COMMIT;');
    } catch (err) {
      this.db.db.exec('ROLLBACK;');
      throw err;
    }

    const block = this.getBlock(params.userId, params.chatId, id)!;
    this.hub.broadcastPersistedEvent(envelope);
    return {
      block,
      referenceUrl: `agy-rich://${block.id}`,
      validation,
    };
  }

  /**
   * Sole permitted pathway to promote a rich block to confirmed_by_tool_call
   * and attach its blockId to messages.rich_block_ids_json (ACP tool_call_update).
   */
  confirmBlockBinding(params: {
    userId: string;
    chatId: string;
    blockId: string;
    messageId: string;
    runId?: string | null;
    toolCallId: string;
  }): RichBlockRecord | null {
    if (!params.messageId || !params.toolCallId) {
      throw new RichContentError('INVALID_BINDING', 'confirmed_by_tool_call requires both messageId and toolCallId.', 400);
    }
    const existing = this.getBlock(params.userId, params.chatId, params.blockId);
    if (!existing) return null;
    if (existing.bindingState === 'confirmed_by_tool_call') return existing;
    const msg = this.db.getMessage(params.userId, params.messageId);
    if (!msg || msg.chatId !== params.chatId || msg.role !== 'assistant') {
      throw new RichContentError('FORBIDDEN', 'Target message does not belong to this chat.', 403);
    }

    const now = Date.now();
    let envelope;
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.db
        .prepare(
          `UPDATE rich_blocks
           SET binding_state = 'confirmed_by_tool_call',
               confirmed_message_id = ?,
               run_id = COALESCE(?, run_id),
               tool_call_id = ?,
               updated_at = ?
           WHERE id = ? AND user_id = ? AND chat_id = ?`
        )
        .run(params.messageId, params.runId ?? null, params.toolCallId, now, params.blockId, params.userId, params.chatId);

      this.db.syncConfirmedRichBlocksForMessageInTx(params.userId, params.messageId, now);

      const updated = this.getBlockInternal(params.blockId)!;
      envelope = this.db.insertSyncEventInTx({
        userId: params.userId,
        eventId: crypto.randomUUID(),
        type: 'rich_block.updated',
        chatId: params.chatId,
        runId: params.runId ?? null,
        payload: { block: updated },
        createdAt: now,
      });

      this.db.db.exec('COMMIT;');
    } catch (err) {
      this.db.db.exec('ROLLBACK;');
      throw err;
    }

    this.hub.broadcastPersistedEvent(envelope);
    return this.getBlock(params.userId, params.chatId, params.blockId);
  }

  /** Strict scope-enforced lookup: denies cross-user and cross-chat block references (SEC-09 / NEG-09). */
  getBlock(userId: string, chatId: string, blockId: string): RichBlockRecord | null {
    const row = this.db.db
      .prepare('SELECT * FROM rich_blocks WHERE id = ? AND user_id = ? AND chat_id = ?')
      .get(blockId, userId, chatId) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  private getBlockInternal(blockId: string): RichBlockRecord | null {
    const row = this.db.db
      .prepare('SELECT * FROM rich_blocks WHERE id = ?')
      .get(blockId) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  listBlocksForChat(userId: string, chatId: string): RichBlockRecord[] {
    this.assertChatOwner(userId, chatId);
    const rows = this.db.db
      .prepare('SELECT * FROM rich_blocks WHERE user_id = ? AND chat_id = ? ORDER BY created_seq ASC')
      .all(userId, chatId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRow(r));
  }

  updateUiStateSnapshot(
    userId: string,
    chatId: string,
    blockId: string,
    uiState: Record<string, unknown>,
    theme: 'light' | 'dark' = 'light',
  ): RichBlockRecord {
    const current = this.getBlock(userId, chatId, blockId);
    if (!current) throw new RichContentError('NOT_FOUND', 'リッチブロックが見つかりません。', 404);
    const state = mergeRichState(current.document.state, uiState);
    const evaluation = evaluateRichDynamicState(compileRichDynamicPlan(current.document, undefined), {
      state, theme, authorizedArtifactIds: this.getAuthorizedArtifactIds(userId, chatId),
    });
    if (!evaluation.valid) {
      throw new RichContentError(evaluation.primaryErrorCode ?? 'RICH_INVALID_STATE',
        evaluation.issues[0]?.message ?? 'Invalid rich state.', evaluation.statusCode, { issues: evaluation.issues });
    }
    const serialized = JSON.stringify(uiState);
    const now = Date.now();
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      const updated = this.db.db
        .prepare('UPDATE rich_blocks SET ui_state_snapshot_json = ?, updated_at = ? WHERE id = ? AND user_id = ? AND chat_id = ?')
        .run(serialized, now, blockId, userId, chatId);
      if (updated.changes === 0) {
        throw new RichContentError('NOT_FOUND', 'リッチブロックが見つかりません。', 404);
      }
      this.db.db.exec('COMMIT;');
    } catch (err) {
      this.db.db.exec('ROLLBACK;');
      throw err;
    }
    return this.getBlock(userId, chatId, blockId)!;
  }

  async saveBlockAsArtifact(params: {
    userId: string;
    chatId: string;
    blockId: string;
    filename: string;
    format: 'svg' | 'md' | 'txt' | 'csv' | 'json' | 'code';
    content?: string;
    actorKind?: 'user' | 'ai' | 'system';
    actorId?: string | null;
    idempotencyKey?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; noOp?: boolean }> {
    await params.assertAuthorized?.();
    if (!this.artifactGateway) {
      throw new RichContentError('ARTIFACT_GATEWAY_UNAVAILABLE', 'ArtifactService is not configured.', 500);
    }
    const block = this.getBlock(params.userId, params.chatId, params.blockId);
    if (!block) {
      throw new RichContentError('NOT_FOUND', 'リッチブロックが見つからないかアクセス権がありません。', 404);
    }
    if (!validateSafeFilename(params.filename)) {
      throw new RichContentError('INVALID_FILENAME', '保存ファイル名が不正です。', 400);
    }

    let contentStr: string;
    if (params.content !== undefined) {
      contentStr = params.content;
    } else if (params.format === 'json') {
      contentStr = JSON.stringify(block.document, null, 2);
    } else if (params.format === 'md') {
      contentStr = `# ${block.title || 'Rich Content'}\n\n\`\`\`json\n${JSON.stringify(block.document, null, 2)}\n\`\`\`\n`;
    } else {
      throw new RichContentError(
        'CONTENT_REQUIRED',
        `format='${params.format}' での保存は自動変換に対応していないため、変換済み content を明示指定してください。`,
        400
      );
    }

    const formatCheck = validateDeclaredFormatFilename(params.format, params.filename);
    if (!formatCheck.ok) {
      throw new RichContentError('FORMAT_FILENAME_MISMATCH', formatCheck.message, 400, {
        format: params.format,
        filename: params.filename,
      });
    }

    return this.artifactGateway.createArtifact({
      userId: params.userId,
      scopeKind: 'chat',
      chatId: params.chatId,
      relPath: params.filename,
      mimeType: formatCheck.mimeType,
      content: Buffer.from(contentStr, 'utf8'),
      actorKind: params.actorKind ?? 'user',
      actorId: params.actorId ?? params.userId,
      idempotencyKey: params.idempotencyKey,
      assertAuthorized: params.assertAuthorized,
      operationSummary: `Save rich block ${block.id} as ${params.filename}`,
    });
  }

  private mapRow(r: Record<string, unknown>): RichBlockRecord {
    return {
      id: String(r.id),
      userId: String(r.user_id),
      chatId: String(r.chat_id),
      confirmedMessageId: r.confirmed_message_id ? String(r.confirmed_message_id) : null,
      tentativeMessageId: r.tentative_message_id ? String(r.tentative_message_id) : null,
      runId: r.run_id ? String(r.run_id) : null,
      toolCallId: r.tool_call_id ? String(r.tool_call_id) : null,
      bindingState: String(r.binding_state) as RichBindingState,
      createdSeq: Number(r.created_seq),
      schemaVersion: Number(r.schema_version),
      title: String(r.title ?? ''),
      document: sanitizeLegacyRichDocument(JSON.parse(String(r.document_json)) as RichDocumentV1),
      uiStateSnapshot: r.ui_state_snapshot_json
        ? (JSON.parse(String(r.ui_state_snapshot_json)) as Record<string, RichStateValue>)
        : null,
      referencedArtifactIds: JSON.parse(String(r.referenced_artifact_ids_json ?? '[]')) as string[],
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }
}
