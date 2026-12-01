# AGY ChatUI Artifact Platform・対象指定編集・軽量リッチ UI アーキテクチャ仕様書

本書は、`tomo8812/AGY-ChatUI` における統合 Artifact 管理・対象指定型 AI 編集依頼・軽量リッチ UI 基盤・内蔵 Artifact MCP サーバー（21 ツール）の最終アーキテクチャを定義する。

---

## 1. 基本設計原則（ACP 透過性）

AGY-ChatUI は **Antigravity（`agy acp`）本来の挙動を一切独自制御しない透過的 ChatUI** である。

- **ネイティブ ACP の忠実な透過**: プロンプト注入、応答本文改変、独自タイマーによるターン制御・強制終了・推測昇格を行わない。
- **テレメトリ無効化の徹底**: ChatUI 管理の `agy acp` 起動時は常に `--disable-telemetry` を付与する（`server/src/acp/client-manager.ts`）。
- **明確な責務境界**: ChatUI はマルチユーザー隔離、リソース上限付きキューイング（`ExecutionScheduler` / `ResourceGovernor`）、ユーザー設定済み権限応答、永続化・同期、UI 描画・トランスポートのみを担当する。

---

## 2. 全体システム構成と責務境界

```text
Browser (React + Vite, React.lazy コード分割)
 ├─ ChatView / MarkdownContent ──▶ shared-ui (RichBlockCard, RichStateStore, RichRenderer,
 │                                            RichChartRenderer, NodeEdgeDiagram, SvgSceneRenderer,
 │                                            PdfCanvasCore, SourceEditor, PinModeToolbar, SpatialPinOverlay)
 └─ ArtifactWorkspace (共通シェル: WorkspaceShell, UnifiedViewerZoomShell,
                       HistoryDrawer, EditRequestPanel, ConflictResolverDialog)
      └─ modules/registry.ts (唯一のコンポジションルート)
           └─ 14 形式モジュール (Pptx, Docx, Xlsx/Csv Grid, Pdf, Image, Svg, Html,
                                 Markdown/Code Source, Diff, Mermaid, Media, Binary)

Server (Node.js / Fastify + WebSocket SyncHub + SQLite WAL/FULL)
 ├─ REST Routes (file-routes, project-routes, rich-routes, edit-request-routes)
 ├─ BuiltinArtifactMcpServer (127.0.0.1 Streamable HTTP, Bearer + Origin 403, 21 tools)
 │      ▼ すべての永続化・ファイル操作・同期イベントはゲートウェイへ一本化
 ├─ ArtifactService (唯一の Artifact 永続化・版管理・同期ゲートウェイ)
 │   ├─ FormatAdapterRegistry (14 形式アダプター、アダプター間相互依存 0)
 │   ├─ PerUserBlobManager (SHA-256 重複排除、putBlobWithLease + 同期 GC)
 │   ├─ IdempotencyFlightCoordinator (同時重複実行抑止 + boot_id 異常終了復旧)
 │   ├─ commit-recovery.ts (T0〜T7 同一 FS ステージング・全状態冪等復旧)
 │   ├─ dep-propagation.ts / batch-restore.ts (依存マニフェスト伝播・一括復元)
 │   ├─ undo-service.ts / merge-policy.ts (操作主体別 Undo/Redo・非干渉証明限定マージ)
 │   ├─ ResourceGovernor (重み付き外部ワーカー同時実行・空きメモリ保護、ACP 非干渉)
 │   └─ DocWorkerSandbox (bubblewrap `--unshare-net` + RLIMIT)
 │        ├─ server/scripts/artifact_doc_worker.py (OOXML/PDF/画像/メディア処理)
 │        └─ server/scripts/artifact_web_renderer.mjs (Artifact HTML/Mermaid 描画)
 ├─ EditRequestService (対象指定依頼管理・TargetSelector 登録表・再解決エンジン)
 └─ RichContentService (Pure-JS 検証・評価・保存・2 層 ACP ターン関連付け)
```

---

## 3. 単一 SQLite データモデルと保存整合性（`T0`〜`T7`）

### 3.1 単一データベース構成（`server/src/db/database.ts`）

SQLite は `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;` で動作し、独立した MCP 専用 DB は持たない。

| テーブル群 | 主な役割 |
| --- | --- |
| `artifacts` | チャット成果物（`scope_kind = 'chat'`）とプロジェクト資料（`scope_kind = 'project'`）を統合管理。`lifecycle_state`（`pending_create` / `active` / `deleted` / `ambiguous_quarantined`）、`source_artifact_id`、`source_base_revision` を保持 |
| `artifact_revisions` | Revision 履歴・操作主体（`actor_kind`: `user` / `ai` / `system`）・`content_sha256`・`blob_available`・構造メタ情報 |
| `artifact_commit_journal` | `T0`〜`T7` コミットジャーナル（`commit_id`, `private_stage_path`, `prev_blob_sha256`, `new_blob_sha256`, `stage`, `server_boot_id`, `staging_isolation_mode`） |
| `artifact_idempotency` | `idempotencyKey` の処理中/確定済みレスポンスと再返却時権限検証メタデータ |
| `artifact_revision_deps`, `artifact_dep_propagation_queue`, `artifact_restore_batches`, `artifact_restore_batch_items` | 依存マニフェスト・永続伝播キュー・依存込みバッチ復元（`failed_partial` 時の未復元親伝播を含む） |
| `ai_edit_requests` | ファイル対象指定型 AI 編集依頼（`target_kind = 'artifact'`、`selector_json`, `status`: `draft` / `sent` / `applied_unverified` / `resolved` / `needs_review` / `stale`） |
| `rich_blocks` | 軽量リッチ UI ブロックの生成データ永続化（通常チャット履歴と同等の保持・削除、専用版管理・容量制限なし）と 2 層ターン関連付け（`run_id`, `tool_call_id`, `confirmed_message_id`, `binding_state`） |
| `sync_events` | ユーザー単位単調連番 `user_seq` による Outbox / WebSocket 再同期イベントログ |

### 3.2 同一 FS ステージング・`T0`〜`T7` 永続化・復旧マトリクス

1. **同一 FS 要件**: 対象ファイルと同一ファイルシステム上の非マウント一時領域（`private_stage_path`）へ書き出し `fsync` する。異 FS 構成時は `503 UNSUPPORTED_CROSS_FS_STORAGE` で安全拒否する。
2. **シンボリックリンク・パス走査防御**: 全中間ディレクトリを `O_NOFOLLOW` で検証する `openContainedRegularFileNoFollow` / `readContainedRegularFileNoFollowStable`（`server/src/files/workspace.ts`）を全ファイル入出力（プロジェクトへのコピー経路および `openCsvCellStream` 単一セルストリーミング読取を含む）に適用する。
3. **原子配置と復旧 (`server/src/artifacts/commit-recovery.ts`)**: `T0`（ブロブリース獲得）→ `T1`（ジャーナル記録）→ `T2`（ステージ書込・`fsync`）→ `T3`（ライブ DB 権限/楽観ロック再検証）→ `T4`（原子 `rename`＋親ディレクトリ `fsync`）→ `T5`（配置後ハッシュ検証）→ `T6`（DB 確定＋`sync_events` 記録）→ `T7`（ジャーナル完了＋リース解放・同期 GC）。起動時 `recoverPendingCommits` は全中間状態を再実行冪等に収束させ、判定不能な外部競合時は必ず `ambiguous_quarantined` へ隔離する。

### 3.3 同期・配信・キャッシュ整合性

- **WebSocket 順序保証 (`server/src/sync/hub.ts`, `web/src/api/ws.ts`)**: サーバーは `user_seq` 連番を発行し、クライアントは `contiguousUserSeq`・`pendingBuffer`・`pong.latestUserSeq`・`snapshotUserSeq` 基準の完全再同期で欠落・順不同を補完する。
- **不変ブロブ配信と単調キャッシュ (`web/src/utils/viewerCache.ts`)**: Revision 固定 URL（`?rev=<rev>&v=<sha12>`）は `Cache-Control: immutable` で配信し、`ByteLruCache`＋`isStaleArtifactVersion` 単調増加ガードで古い版による上書きを防止する。

---

## 4. 形式別アダプター・3 実行プロファイル・外部ワーカー隔離

### 4.1 3 実行プロファイルと `ResourceGovernor`

最低導入条件は **`Base ChatUI`（1 GB RAM / 1/8 OCPU、事前ビルド済みバンドル、ACP 同時実行数 1）** とする。下表の RAM 数値は `deploy/setup-doc-runtime.sh` の自動導入プロファイル判定しきい値（`INSTALL_DOC_RUNTIME=0|compact|full` で上書き可能）であり、機器の推奨構成ではない。

| プロファイル | 条件（`auto` しきい値） | 利用可能な機能 |
| --- | --- | --- |
| **`Base ChatUI`** | RAM `< 2.2 GiB` または `/opt/agy-doc-runtime` 未導入 | 通常チャット、軽量リッチ UI 全機能、Pure-JS Artifact（Markdown/Code/CSV/SVG/Diff/Mermaid/HTML 閲覧・編集、Media 閲覧・対象指定）、Pure-JS 構造読取・対象指定、既存 PPTX→PDF 閲覧非退行 |
| **`Compact Doc Runtime`** | `2.2 GiB ≤` RAM `< 3.5 GiB`（Python venv + LibreOffice + Poppler + Pandoc + qpdf + ffmpeg） | 上記に加え PPTX/DOCX/XLSX/PDF/画像/メディアの高度解析・編集・描画・検証・変換 |
| **`Full Runtime`** | RAM `≥ 3.5 GiB`（`Compact Doc Runtime` + 隔離 Chromium + resvg） | 上記に加え HTML/Mermaid/Markdown のサーバー側ヘッドレス描画・レイアウト検証 |

- `ResourceGovernor`（`server/src/artifacts/resource-governor.ts`）は外部ワーカーの重み付き同時実行予算（`libreoffice`/`chromium` 重み 2、`python`/`ffmpeg`/`resvg` 重み 1）と cgroup / `/proc/meminfo` 空きメモリ保護を独立管理し、予算超過時は無期限待機せず即座に `503 RESOURCE_BUSY` を返却し、ACP `ExecutionScheduler` に一切干渉しない。
- `DocWorkerSandbox`（`server/src/artifacts/sandbox-worker.ts`）は `bwrap --unshare-all --unshare-net`・RLIMIT（標準タイムアウト `600,000ms`、大規模エクスポート `1,800,000ms`、出力ファイル上限 `512MB`、Zip 展開総量 `512MB`）・一時ディレクトリ隔離・出力 `NOFOLLOW` 検証で外部ワーカーを隔離する。外部ランタイム導入環境で `bwrap` 不在かつ `ALLOW_UNSANDBOXED_DOC_WORKERS=1` 未許可の場合は `503 SANDBOX_REQUIRED` を返却する。

### 4.2 14 形式アダプターと能力 API

`server/src/artifacts/adapters/` の 14 形式アダプター（PPTX, DOCX, XLSX, CSV, PDF, Image, SVG, HTML, Markdown, Code, Diff, Mermaid, Media, Binary）は `FormatAdapter` 共通契約のみに準拠し、アダプター間直接依存・独自保存・独自通知を持たない。実行環境に応じた対応／非対応（`unsupported_by_format` 等）は `artifact_capabilities` で統一申告される。

---

## 5. 対象指定型 AI 編集依頼とプロジェクト原本保護

- **共通選択登録表 (`shared/target-selection-registry.ts`, `web/src/components/shared-ui/pin/`)**: 対象指定対応 13 ファイル形式の 24 選択方式を単一登録表で管理し、UI・REST・MCP・能力 API が完全に一致する。表外方式（Binary および軽量リッチ回答を含む）は新規指定を拒否する。
- **再解決とフェイルクローズ**: 要素変更・削除・位置移動・複数一致・座標解決不能など同一性を安全に証明できない場合は自動適用せず `needs_review` / `stale` としてユーザー再確認を要求する。
- **プロジェクト原本保護**: プロジェクト原本を AI 編集する場合はチャット作業コピー（`source_artifact_id`・`source_base_revision` 保持）を作成する。内蔵 MCP からのプロジェクト原本書込は常に `403 FORBIDDEN` とし、原本更新後の作業コピー反映は `409 ARTIFACT_CONFLICT`＋`ConflictResolverDialog` で差分確認を必須化する。
- **未確認適用ワークフロー**: `edit_request_mark_applied` は `applied_unverified` のみへ遷移させ、ユーザー明示確認のみで `resolved` とする。

---

## 6. 軽量リッチ UI 基盤と 2 層 ACP ターン関連付け

- **通常のチャット回答としての扱い**: リッチ回答の生成データは通常のチャット履歴と同等に保存・保持・削除し、再表示時は生成データからブラウザで描画する。既存回答の書き換え・対象指定編集・専用の版管理/復元・ユーザー別専用保存容量上限は設けず、修正依頼は通常チャットで新規回答を生成する。
- **宣言的スキーマと Pure-TS AST 評価 (`shared/rich-schema.ts`, `server/src/rich/rich-validator.ts`, `web/src/components/shared-ui/RichExprEvaluator.ts`)**: `eval` / `new Function` / 任意 `<script>` / 外部画像 URL 取得を軽量リッチ UI 経路で完全遮断する。
- **静的＋動的上限と評価後検証**: 静的検証（JSON ≤ 4MB、静的ノード ≤ 2,000、ツリー深度 ≤ 32、`repeat` 入れ子深度 ≤ 5、配列点数 ≤ 50,000、静的 SVG 要素 ≤ 5,000、式長 ≤ 4,096 文字）および `computed` 循環参照検出（`400 RICH_COMPUTED_CYCLE`）に加え、展開後 10,000 ノード・10,000 SVG 要素・100,000 AST ステップ・2MB 状態の動的上限、および式評価後の SVG / URL / アクション引数検証（Post-Evaluation Validation）を強制する。
- **クライアント完結状態管理 (`RichStateStore.ts`)**: 状態キー単位・プロジェクション単位購読により、スライダー・タブ・ソート・式再計算・テーマ切替時にサーバー通信・LLM 要求を 0 件に保つ。
- **副作用アクション分離 (`RichActionRunner.ts`)**: `onChange`・選択・状態復元からの `RichSideEffectAction` 発火を遮断し、ユーザーの明示クリック/送信時のみ検証付きで実行する。
- **2 層 ACP ターン関連付け**: `confirmed_by_tool_call`（`confirmed_message_id` 非 NULL）のみ回答直下へ自動添付し、`tentative_sole_turn` / `unattached` は推測昇格・自動添付しない。他ユーザー/他チャット `agy-rich://<blockId>` 参照はサーバー・クライアント双方で無条件拒否する。
- **モデル向け常時スキーマ・利用指針提供 (`server/src/rich/rich-mcp-contract.ts`)**: 内蔵 MCP サーバーは MCP `instructions` と `rich_create`（`_meta['antigravity/alwaysLoad']: true`）の静的ツール定義に利用指針・ノード/式/アクション/上限の単一ソース契約を内蔵し、全 21 ツールの `tools/list` 総量を `agy acp` の Eager 予算内に収めることで、`rich_capabilities` の事前呼出なしに直接 `rich_create` を利用可能とする（`rich_capabilities` も同一契約ソースを共有）。

---

## 7. 統合ビューアー（`ArtifactWorkspace`）と共通 UI 層（`shared-ui`）

- **全 4 起動経路の統一**: チャット添付ピル、Markdown 内リンク、ツール出力 Artifact カード、プロジェクト資料モーダルの 4 経路すべてが `ArtifactWorkspace` を起動する。旧 `ArtifactViewerModal.tsx`・旧 CSS・移行シム（`prototypeModuleFor`）は PR 4 で完全撤去済み。
- **単一所有と非循環構造**: `web/src/components/ArtifactWorkspace/modules/registry.ts` が唯一のコンポジションルートであり、共通シェル→形式モジュール逆依存 0 件、形式モジュール間依存 0 件、循環依存 0 件を維持する。
- **共通 UI 実共用**: `PdfCanvasCore`（`pdfjs-dist` 単一所有）、`UnifiedViewerZoomShell`（単一ズーム/パン基盤）、`RichChartRenderer`（`d3-scale`/`d3-shape` 単一所有）、`NodeEdgeDiagram`（`@dagrejs/dagre` 単一所有）、`shared-ui/editor/`（`SourceEditor` / `CodeMirrorMergeDiffView`、`@codemirror/*` 単一所有）を `shared-ui` / 共通コンポーネントとして実共用する。
- **リアルタイム 8 状態維持**: `artifact.updated` 受信時もビューアーを閉じず、頁・スクロール・ズーム・モード・検索・選択・未保存編集・メディア再生位置を維持する。

---

## 8. 内蔵 Artifact MCP サーバー（21 ツール）

`server/src/mcp/builtin-artifact-mcp.ts` は `127.0.0.1` ループバック限定 Streamable HTTP で 21 ツール（`artifact_*` 13、`edit_request_*` 3、`rich_*` 5）を提供する。

- **認証・越境防御**: `Host` ヘッダー検証、セッション単位 Bearer トークン（即失効）、`Origin` ヘッダー無条件 `403` 拒否、入口および Stage T3 での 2 回ライブ DB 権限再検証を強制する。
- **プロンプトインジェクション分離**: `edit_request_get` は `userInstruction` と `untrustedTargetContent`（および必要時の領域 PNG `image`）を厳密分離して返却する。

---

## 9. 継続的アーキテクチャ・セキュリティ適合性保証（CI 陰性自己テスト）

以下の自動検査（`NEG-01`〜`NEG-11`）が CI で常時実行され、意図的違反を注入した陰性自己テストで検出器自身の健全性を保証する：

- `server/tests/architecture-conformance.test.ts`: ゲートウェイ除去到達可能性検査（`NEG-01`）、アダプター隔離（`NEG-02`）、リッチ UI コード実行禁止（`NEG-05`）、テストフィクスチャ流出禁止（`NEG-11`）、ACP 透過性（`ARCH-15`）。
- `server/tests/frontend-architecture-conformance.test.ts`: 旧モーダル/別名/旧 CSS 残置・重複エンジン検出（`NEG-03`）、コンポジションルート除去グラフ検査（`NEG-04`）、製品 UI 出力境界検査（`UX-09`）、本番バンドル境界検査（`NEG-11`）。
- `server/tests/rich-security-negative.test.ts`: 静的・評価後サニタイズ＆アクション分離（`NEG-06`）、無機能操作部品拒否（`NEG-07`）、`computed` 循環＆動的上限（`NEG-08`）、越境参照・未確定添付拒否（`NEG-09`）。
- `server/tests/artifact-core-durability.test.ts`: `T1`〜`T7` 障害注入復旧（`ARCH-05`）、プロジェクト原本競合 `409` / MCP `403`（`NEG-10`）。
- `server/tests/resource-governance-and-bounds.test.ts`: 低リソース動作・同時実行予算・コード分割・購読隔離・ブロブ GC・LRU キャッシュ（`PERF-01`〜`PERF-06`）。
