# AGY ChatUI Artifact Platform・対象指定編集・宣言型インタラクティブ UI アーキテクチャ仕様書

本書は、`tomo8812/AGY-ChatUI` における統合 Artifact 管理・対象指定型 AI 編集依頼・宣言型インタラクティブ UI 基盤・内蔵 Artifact MCP サーバー（16 ツール）の最終アーキテクチャを定義する。

---

## 1. 基本設計原則（ACP 透過性）

AGY-ChatUI は **Antigravity（`agy acp`）本来の挙動を一切独自制御しない透過的 ChatUI** である。

- **ネイティブ ACP の忠実な透過**: プロンプト注入、応答本文改変、独自タイマーによるターン制御・強制終了・推測昇格を行わない。インタラクティブ UI の仕様提供は Antigravity ネイティブの Global Rules（`.gemini/config/rules/agy-chatui-ui.md`, `trigger: always_on`）に委任する。
- **MCP の承認**: `agy acp` が `settings.json` の許可ルールを評価する。ChatUI は ACP が発行した承認要求を利用者に渡し、選択結果を返す。Windows の `agy acp` 1.6.3 で、許可・確認・拒否の動作を実測した。
- **テレメトリ無効化の徹底**: ChatUI 管理の `agy acp` 起動時は常に `--disable-telemetry` を付与する（`server/src/acp/client-manager.ts`）。
- **明確な責務境界**: ChatUI はマルチユーザー隔離、リソース上限付きキューイング（`ExecutionScheduler` / `ResourceGovernor`）、ユーザー設定済み権限応答、永続化・同期、UI 描画・トランスポートのみを担当する。

---

## 2. 全体システム構成と責務境界

```text
Browser (React + Vite, React.lazy コード分割)
 ├─ ChatView / MarkdownContent ──▶ shared/rich-declarative-parser.ts
 │                                 └─ shared-ui (RichInlineBlock, RichStateStore, V1DocumentSurface → OpenUiSurface → OpenUI Renderer,
 │                                               RichChartRenderer, NodeEdgeDiagram, SvgSceneRenderer,
 │                                               PdfCanvasCore, SourceEditor, PinModeToolbar, SpatialPinOverlay)
 └─ ArtifactWorkspace (共通シェル: WorkspaceShell, UnifiedViewerZoomShell,
                       HistoryDrawer, EditRequestPanel, ConflictResolverDialog)
      └─ modules/registry.ts (唯一のコンポジションルート)
           └─ 14 形式モジュール (Pptx, Docx, Xlsx/Csv Grid, Pdf, Image, Svg, Html,
                                 Markdown/Code Source, Diff, Mermaid, Media, Binary)

Server (Node.js / Fastify + WebSocket SyncHub + SQLite WAL/FULL)
 ├─ Profile Init / Env Isolation ──▶ Builtin Global Rules (.gemini/config/rules/agy-chatui-ui.md, always_on)
 ├─ REST Routes (file-routes, project-routes, edit-request-routes)
 ├─ BuiltinArtifactMcpServer (127.0.0.1 Streamable HTTP, Bearer + Origin 403, 16 tools)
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
 └─ EditRequestService (対象指定依頼管理・TargetSelector 登録表・再解決エンジン)
```

---

## 3. 単一 SQLite データモデルと保存整合性（`T0`〜`T7`）

### 3.1 単一データベース構成（`server/src/db/database.ts`）

SQLite は `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;` で動作し、独立した MCP 専用 DB やインタラクティブ UI 専用テーブルは持たない（UI 宣言は通常のチャット回答本文として `messages` テーブルに保存・復元される）。

| テーブル群 | 主な役割 |
| --- | --- |
| `artifacts` | チャット成果物（`scope_kind = 'chat'`）とプロジェクト資料（`scope_kind = 'project'`）を統合管理。`lifecycle_state`（`pending_create` / `active` / `deleted` / `ambiguous_quarantined`）、`source_artifact_id`、`source_base_revision` を保持 |
| `artifact_revisions` | Revision 履歴・操作主体（`actor_kind`: `user` / `ai` / `system`）・`content_sha256`・`blob_available`・構造メタ情報 |
| `artifact_commit_journal` | `T0`〜`T7` コミットジャーナル（`commit_id`, `private_stage_path`, `prev_blob_sha256`, `new_blob_sha256`, `stage`, `server_boot_id`, `staging_isolation_mode`） |
| `artifact_idempotency` | `idempotencyKey` の処理中/確定済みレスポンスと再返却時権限検証メタデータ |
| `artifact_revision_deps`, `artifact_dep_propagation_queue`, `artifact_restore_batches`, `artifact_restore_batch_items` | 依存マニフェスト・永続伝播キュー・依存込みバッチ復元（`failed_partial` 時の未復元親伝播を含む） |
| `ai_edit_requests` | ファイル対象指定型 AI 編集依頼（`target_kind = 'artifact'`、`selector_json`, `status`: `draft` / `sent` / `applied_unverified` / `resolved` / `needs_review` / `stale`） |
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
- `DocWorkerSandbox`（`server/src/artifacts/sandbox-worker.ts`）は `bwrap --unshare-all --unshare-net`・RLIMIT（標準タイムアウト `600,000ms`、大規模エクスポート `1,800,000ms`、出力ファイル上限 `512MB`、Zip 展開総量 `512MB`）・一時ディレクトリ隔離・出力 `NOFOLLOW` 検証で外部ワーカーを隔離する。外部ランタイム導入環境で `bwrap` 不在かつ `ALLOW_UNSANDBOXED_DOC_WORKERS=1` 未許可の場合は `503 SANDBOX_REQUIRED` を返却する。 Chromium は実効メモリ3.5 GiB以上のFull Runtimeに限ってRSS上限768 MiBを選ぶ。子プロセス木と親の最大出力受取りの予約を `ResourceGovernor` で既存の重み枠と併せて確保し、現在の空きRAMまたは上位cgroupに余裕が足りない場合は `503 RESOURCE_BUSY`。既存の出力上限・隔離・RSS集計は変更しない。

### 4.2 14 形式アダプターと能力 API

`server/src/artifacts/adapters/` の 14 形式アダプター（PPTX, DOCX, XLSX, CSV, PDF, Image, SVG, HTML, Markdown, Code, Diff, Mermaid, Media, Binary）は `FormatAdapter` 共通契約のみに準拠し、アダプター間直接依存・独自保存・独自通知を持たない。実行環境に応じた対応／非対応（`unsupported_by_format` 等）は `artifact_capabilities` で統一申告される。

---

## 5. 対象指定型 AI 編集依頼とプロジェクト原本保護

- **共通選択登録表 (`shared/target-selection-registry.ts`, `web/src/components/shared-ui/pin/`)**: 対象指定対応 13 ファイル形式の 24 選択方式を単一登録表で管理し、UI・REST・MCP・能力 API が完全に一致する。表外方式（Binary および軽量リッチ回答を含む）は新規指定を拒否する。
- **再解決とフェイルクローズ**: 要素変更・削除・位置移動・複数一致・座標解決不能など同一性を安全に証明できない場合は自動適用せず `needs_review` / `stale` としてユーザー再確認を要求する。
- **プロジェクト原本保護**: プロジェクト原本を AI 編集する場合はチャット作業コピー（`source_artifact_id`・`source_base_revision` 保持）を作成する。内蔵 MCP からのプロジェクト原本書込は常に `403 FORBIDDEN` とし、原本更新後の作業コピー反映は `409 ARTIFACT_CONFLICT`＋`ConflictResolverDialog` で差分確認を必須化する。
- **未確認適用ワークフロー**: `edit_request_mark_applied` は `applied_unverified` のみへ遷移させ、ユーザー明示確認のみで `resolved` とする。

---

## 6. ネイティブ宣言型インタラクティブ UI 基盤

- **内蔵 Global Rules によるモデル仕様提供 (`server/src/rich/builtin-ui-rules.ts`, `server/src/rich/rich-mcp-contract.ts`)**: `shared/rich-schema.ts`・`rich-mcp-contract.ts`・`rich-validator.ts` を単一情報源（SSOT）として `.gemini/config/rules/agy-chatui-ui.md`（YAML frontmatter `trigger: always_on`）を生成し、プロファイル初期化・起動時同期・隔離環境起動時にユーザープロファイルへ原子配置する（ユーザー自身の Rules には一切干渉しない）。プロンプト注入・ターン追加メッセージ・UI 生成専用 MCP ツールは使用せず、利用判断とコンテキスト管理を Antigravity に委任する。
- **宣言構文・ストリーミング解析 (`shared/rich-declarative-parser.ts`, `web/src/components/MarkdownContent.tsx`, `web/src/components/shared-ui/RichInlineBlock.tsx`)**: 通常のアシスタント Markdown 回答内に `<ui:...>`（単独コンポーネント）および `<ui state={...} computed={...} sources={...}>...</ui>`（状態スコープ）を直接混在でき、ストリーミング中は成立した範囲から順次描画し、未完成の末尾タグのみ描画を保留する。コードフェンス・インラインコード・数式ブロック・ユーザー入力・ツールログ内のタグは UI として解釈しない。固定の外枠カードで囲まず文章と自然に混在させ、不正構文は該当箇所のみ局所フォールバックする。
- **通常のチャット回答としての保存・復元**: UI 宣言は通常文章と同じ `messages` テーブルで保存・復元され、専用 DB テーブル・専用 REST API・`agy-rich://` 参照 URL を持たない。操作中の状態はブラウザ内（`RichStateStore`）で保持し、再表示時は宣言の初期状態から描画する。
- **宣言的スキーマと Pure-TS AST 評価 (`shared/rich-schema.ts`, `server/src/rich/rich-validator.ts`, `web/src/components/shared-ui/RichExprEvaluator.ts`)**: 全 56 コンポーネント・9 アクションを維持し、`eval` / `new Function` / 任意 `<script>` / 外部画像 URL 取得を完全遮断する。
- **静的＋動的上限と評価後検証**: 静的検証（JSON ≤ 4MB、静的ノード ≤ 2,000、ツリー深度 ≤ 32、`repeat` 入れ子深度 ≤ 5、配列点数 ≤ 50,000、静的 SVG 要素 ≤ 5,000、式長 ≤ 4,096 文字）および `computed` 循環参照検出（`400 RICH_COMPUTED_CYCLE`）に加え、展開後 10,000 ノード・10,000 SVG 要素・100,000 AST ステップ・2MB 状態の動的上限、および式評価後の SVG / URL / アクション引数検証（Post-Evaluation Validation）を強制する。
- **クライアント完結状態管理 (`RichStateStore.ts`)**: 状態キー単位・プロジェクション単位購読により、スライダー・タブ・ソート・式再計算・テーマ切替時にサーバー通信・LLM 要求を 0 件に保つ。
- **副作用アクション分離 (`RichActionRunner.ts`)**: `onChange`・選択・状態復元からの `RichSideEffectAction` 発火を遮断し、ユーザーの明示クリック/送信時のみ検証付きで実行する。`save_to_artifact` は標準の `POST /api/chats/:chatId/artifacts`（`declaredFormat` 付きファイル名・形式・内容・認可検証）を利用する。

---

## 7. 統合ビューアー（`ArtifactWorkspace`）と共通 UI 層（`shared-ui`）

- **全 4 起動経路の統一**: チャット添付タイル、Markdown 内リンク、ツール出力 Artifact カード、プロジェクト資料モーダルの 4 経路すべてが `ArtifactWorkspace` を起動する。旧 `ArtifactViewerModal.tsx`・旧 CSS・移行シム（`prototypeModuleFor`）は PR 4 で完全撤去済み。
- **単一所有と非循環構造**: `web/src/components/ArtifactWorkspace/modules/registry.ts` が唯一のコンポジションルートであり、共通シェル→形式モジュール逆依存 0 件、形式モジュール間依存 0 件、循環依存 0 件を維持する。
- **共通 UI 実共用**: `PdfCanvasCore`（`pdfjs-dist` 単一所有）、`UnifiedViewerZoomShell`（単一ズーム/パン基盤）、`RichChartRenderer`（`d3-scale`/`d3-shape` 単一所有）、`NodeEdgeDiagram`（`@dagrejs/dagre` 単一所有）、`shared-ui/editor/`（`SourceEditor` / `CodeMirrorMergeDiffView`、`@codemirror/*` 単一所有）を `shared-ui` / 共通コンポーネントとして実共用する。
- **通常閲覧と位置指定／直接編集の分離**: 通常閲覧は共通ヘッダー・閲覧本体・共通依頼入力欄を基本とし、形式固有のナビゲーション・ページ番号入力・検索パネル・ズームボタンは表示しない。PDF は連続ページをスクロール／ピンチで閲覧する。位置指定／直接編集の対象操作、メディア再生、保存済み依頼の対象への移動は維持する。
- **リアルタイム状態維持**: `artifact.updated` 受信時もビューアーを閉じず、頁・スクロール・ズーム・モード・選択・未保存編集・メディア再生位置および編集モードに存在する検索状態を維持する。通常閲覧から廃止された検索・ナビゲーションパネルの状態は対象外。

---

## 8. 内蔵 Artifact MCP サーバー（16 ツール）とビルトイン配布方針

`server/src/mcp/builtin-artifact-mcp.ts` は `127.0.0.1` ループバック限定 Streamable HTTP で 16 ツール（`artifact_*` 13、`edit_request_*` 3）を提供する。

- **固定名・先頭提供（ビルトイン共通方針）**: ChatUI の責務は、すべてのビルトイン（Skills・MCP・Rules）を配布元の固定名で先に Antigravity（AGY）へ提供することであり、既存プロファイル・既存チャットでも更新版を同じ名前で反映する。同名カスタムが存在する場合も ChatUI 側で優先順位の逆転・除外・別名退避（改名）・追加拒否を行わず、ビルトインを先に提供した上で名前衝突の最終解決は AGY に委ねる。
  - **Skills**: すべての Built-in スキルを配布元の固定スラッグで先に提供する（一覧・取得・チャット別 HOME・strict `bwrap` の全経路）。Built-in は読み取り専用で無効化の対象外とし、カスタム Skill の内容は維持する。
  - **MCP**: 内蔵サーバーは常に固定名 `agy_artifact` で外部 MCP より先に ACP `mcpServers` へ登録する（改名・名称追跡・許可ルール移行は行わない）。既存の認可および利用者の `settings.json` 承認設定は維持する。
  - **Rules**: `.gemini/config/rules/agy-chatui-ui.md` をビルトイン所有の固定配布先とし、初回配置・既存環境更新の両方で同期する（ユーザー自身の Rules には干渉しない）。
- **準備完了の条件**: 全内蔵スキルの配布・参照、内蔵ルールの実行環境への配置、内蔵 MCP の起動と ACP への引き渡しが揃わなければ、正常として続行しない。内蔵機能にオン・オフを設けず、実行許可は既存のネイティブ設定と ACP が提示する選択肢に委ねる。チャットと未送信入力を保持して原因別の次の操作を表示し、同じチャットから再試行する。明示的なセッション切替も、交換先が準備できてから反映する。並行するネイティブ処理の出力は、明確な出所がない限り別の応答に紐付けず、作業領域に残して案内する。AGY のプロンプトやネイティブ動作は代替しない。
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
