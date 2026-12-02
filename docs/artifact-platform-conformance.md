# Artifact Platform 機能棚卸し・適合性マトリクス（PR 4 最終確定版）

本書は設計書 §11.1 の要件トレーサビリティ台帳（最終確定版）。PR 1・PR 2・PR 3A・PR 3B の実装・検証履歴および PR 4 の旧実装撤去・最終アーキテクチャ/E2E/低リソース性能/セキュリティ監査結果を収録する。

## 1. スコープおよびステータス定義

- **PR 1〜PR 3B（履歴）**: Core 基盤・単一 SQLite・復旧・14 形式アダプター・初期内蔵 MCP・`shared-ui` 共通基盤・全 14 形式 UI・対象指定・全 4 起動経路移行・チャット統合。
- **PR 4（本最終確定版）**: 改訂版設計書に準拠した **有効要件 111 件**（`MCP-21` のみ廃止・欠番）、**内蔵 MCP 21 ツール**、**対象指定 13 ファイル形式・24 方式**、リッチ回答の通常チャット回答化（専用版管理・容量制限なし）への統一、旧 `ArtifactViewerModal.tsx`・旧 CSS・移行シム（`prototypeModuleFor`）・旧 PPTX 変換ラッパー（`convertPresentationToPdfCached`）完全撤去、テスト専用固定資産の本番 `dist` 除外、全要件適合性検査（`NEG-01`〜`NEG-11`・`UX-09`・`UX-10`）、全対応ビューポート E2E（PC 5 解像度・iPhone 3 解像度・ライト/ダークテーマ）、低リソース構成性能実測（`PERF-01`〜`PERF-06`）、最終提出物（`docs/artifact-platform-architecture.md`・本書）確定。
- **ステータス 4 区分**:
  - **対応済み**: 設計書の要求仕様通りに実装・動作確認が完了。
  - **部分実装**: コア機能または主要サブセットは実装・検証済みだが、形式固有の構造保護制約（例: SmartArt `chMax` 上限超過やスタブ `layoutDef` の安全拒否、保護ノード非破壊拒否）や後続フェーズの UI 側未実装が残るもの。
  - **未実装**: まだ未実装のもの（PR 3B・PR 4 予定の UI・最終監査項目を含む）。
  - **設計上許容された非対応**: 設計書 4.1〜4.3 節の形式方針または実ファイル技術調査に基づき、`unsupported_by_format` として非対応と確定したもの。

### 検証レイヤー定義と検証結果ステータスの分離（設計書 §11.1 / §11.3）

すべての要件・検証記録において、**検証レイヤー（`L1`〜`L5`：設計上どの忠実度で検証すべきか）** と **検証結果ステータス（実際に実施し合格／失敗／未実施となったか）** を厳格に分離する。

- **検証レイヤー（設計属性）**:
  - **`L1` (Unit / Contract / Static)**: 純粋ロジック・スキーマ検証・境界値（上限ちょうど＝許可／上限+1＝拒否）・ペイロード契約・静的依存/バンドル監査・メタテスト（`NEG-01`〜`05`, `NEG-11`）。
  - **`L2` (Integration: Real DB/FS/HTTP)**: 実 SQLite（`WAL` + `synchronous=FULL`）・実 FS（`fsync`/障害注入）・実 Streamable HTTP MCP・実 WS 同期。
  - **`L3` (Real-Runtime Measurement)**: 実行環境全体（ACP・子プロセス含む）の実メモリ制限（cgroup v2 `memory.peak`/`memory.current` 等）・中核／追加機能の分離測定・実ワーカー隔離実行・実ビルドバンドル計測・実ファイル処理・定量 SSIM 計測・GC 後残留メモリ収束計測。
  - **`L4` (Browser E2E)**: 実ビルド成果物に対する Playwright 実ブラウザ操作（最小幅境界・代表解像度・ライト/ダークテーマ・WCAG AA コントラスト・リアルタイム同期・実ブラウザ初期表示時間および操作応答性 p95・仮想テーブル有界性）。
  - **`L5` (Manual / Real-Device)**: 実 `agy acp` バイナリ連携・物理 iPhone Safari/PWA 実機操作・実 Microsoft Office デスクトップ再開封・人手 UX 品質レビュー。
- **検証結果ステータス（実施記録・未実行テスト非計上ルール）**:
  - **`VERIFIED (REAL RUNTIME)`**: 実 SQLite・実 FS・実 Streamable HTTP MCP・実ドキュメント/メディア処理・実行環境全体の実メモリ/cgroup 計測・実ビルド成果物、または実 `agy acp`・物理 iPhone 実機・人手 UX レビューを **実際に実行し合格した** 項目。環境変数 `AGY_TEST_FULL_RUNTIME_DIR` が未設定の Base 環境では、Full Runtime テストは `it.skipIf(...)` により明示的に **SKIPPED** 扱いとし、未実行テストを成功（passed）として計上しない。
  - **`VERIFIED (MOCK / EMULATION)`**: 拡張モック ACP クライアント（`agyMode: 'mock'`）または Playwright ブラウザ（デスクトップ / iPhone ビューポートエミュレーション）で **実際に実行し合格した** 項目（実 `agy`・実 Microsoft Office デスクトップ・物理 iPhone の動作保証には含めない）。
  - **`FAILED`**: 実際に実行し不合格となった項目（原因の切り分け・対処が完了するまで曖昧にしない）。
  - **`UNVERIFIED`**: 当該レイヤーの検証が未実施の項目（例: 開発/CI 環境に実 `agy` バイナリ、物理 iPhone、実 Microsoft Office、または Full Runtime 外部ツールが存在しないため未実行の項目）。

---

## 2. PR 2 サーバー側品質検証と PR 3A UI 視覚一致検証の明確な区別

設計書 4.3 節・第 10 章・11.1 節における検証責務を以下の通り厳格に分離する。

| 検証項目 | フェーズ | 責務・検証内容 | 実装箇所 |
| --- | --- | --- | --- |
| **PPTX 文字溢れ・枠外・重なり検査** | **PR 2（本 PR）** | 各図形の段落/フォントサイズ/行折り返しと `a:xfrm` 寸法からテキスト高さ超過（`PPTX_TEXT_OVERFLOW`）を算出し（20 スライド超過時は超過分を `unverified` 明示）、スライド外はみ出し（`PPTX_SHAPE_OUT_OF_BOUNDS`）・図形重なり（`PPTX_SHAPE_OVERLAP`）と合わせて検出する。 | `server/scripts/artifact_doc_worker.py` (`verify_pptx_text_overflow`, `verify_office`) |
| **PPTX サーバー側レイヤー分解視覚整合（SSIM / MAE）** | **PR 2（本 PR）** | `render_presentation_layer` が生成する背景プレート PNG と各透過スプライト PNG（空プレースホルダーの透過扱い含む）をサーバー側で合成し、LibreOffice Impress が出力した原本スライド全体 PNG とグレースケール 8×8 ブロック SSIM / MAE を比較検証する（チェック ID: `layer_visual_consistency`、`verificationLayer: "server_side_layer_decomposition"`）。`options: { slideIndices, maxSlides, maxShapesPerSlide }` により任意スライドを対象化可能とし、各スライドを **`verified` / `failed` / `skipped_resource_limit` / `unverified`** の 4 状態＋根拠（SSIM/MAE・図形数・予算理由）で返却する。**一部スライドのみ検証成功した場合は文書全体の成功（`passed`）として扱わず、`layer_visual_consistency: "unverified"`・`coverage: "partial"` を返す。** | `server/scripts/artifact_doc_worker.py` (`verify_pptx_layer_visual_consistency`, `compute_image_ssim_and_mae`), `server/src/artifacts/artifact-service.ts` (`verifyArtifact`), `server/src/mcp/builtin-artifact-mcp.ts` (`artifact_verify`), `server/src/routes/file-routes.ts` |
| **PPTX UI レイヤー分離キャンバス視覚一致（`UX-07`）** | **PR 3A** | ブラウザ上の `PptxModule.tsx` レイヤー分離キャンバス（背景プレート＋DOM/SVG 要素＋透過スプライト）の描画結果と、確定後 LibreOffice PNG との bbox＋SSIM 視覚一致およびゴースト 0 件を検証する。PR 2 のサーバー側レイヤー分解検証とは別レイヤーとして区別する。 | `web/src/components/ArtifactWorkspace/modules/PptxModule.tsx`（PR 3A） |
| **DOCX レイアウト品質検査** | **PR 2（本 PR）** | `sectPr` 余白・ページ幅と表/図形幅の超過（`docx_margin_overflow`）、過度な埋め込み画像サイズ（`docx_oversized_embed`）、LibreOffice PDF 出力の空白ページ（`docx_blank_page`）および保護ノード・リンク整合を検査する（チェック ID: `layout_quality`）。 | `server/scripts/artifact_doc_worker.py` (`verify_docx_layout_quality`) |
| **XLSX 数式 4 区分評価・文字切れ検査** | **PR 2（本 PR）** | 隔離コピーの LibreOffice Calc 再計算で数式セルを `evaluated_lo` / `cached_existing` / `unevaluated_unsupported` / `error_formula` の 4 区分で評価し（`formula_values`）、さらに列幅メトリクス＋LibreOffice PDF 出力の `###` 検出により数値/文字列の文字切れ（`text_truncation`）を検証する。 | `server/scripts/artifact_doc_worker.py` (`verify_workbook_formulas`, `verify_xlsx_text_truncation`) |

---

## 3. SmartArt ノード増減（`pptx.smartart.add_or_remove_node`）実ファイル・LibreOffice 技術調査結果

設計書 4.3 節の「`dgm:dataModel`＋`dgm:drawing` 幾何同期の成立可否を実ファイルと LibreOffice 描画で検証し、破綻なく動作する図種のみ対応、それ以外は `unsupported_by_format` を明示申告」に従い、LibreOffice 24.2 の DrawingML Diagram レイアウトエンジン（`DIAGRAM_IGNORE_EXTDRAWINGS=1`＋`dgm:layoutDef` 再評価）を含めた包括的技術調査を実施した。

### 3.1 調査環境・対象ファイルと 6 検証観点

1. **実 PowerPoint 生成フィクスチャ**: Apache POI 由来実ファイル `smartart-simple.pptx`（`layoutId = urn:microsoft.com/office/officeart/2005/8/layout/venn1`、`chMax = 7`、各ノードに背景円 `circN` と外部放射テキストボックス `circNTx` の 2 `pres` ポイントを持つ）
2. **OOXML 仕様準拠 `dgm:layoutDef` フィクスチャ**: `cycle4`（`alg="cycle"`）、`pyramid1`（`alg="pyra"`）、`matrix1`（`alg="snake"`）、`hierarchy1`（階層親子 `parentNodeId`＋ネスト `lin`）、`vList2` / `process1`（線形リスト・プロセス）、およびスタブ空 `layoutDef` を持つ `venn_stub`
3. **検証ツール**: LibreOffice Impress 24.2.7（`DIAGRAM_IGNORE_EXTDRAWINGS=1` `odp -> pptx` レイアウト再計算および通常 `impress_pdf_Export` / `impress_png_Export`）、`pypdf`、`validate_package`、`verify_office`
4. **6 検証観点の実測確認**:
   - **(1) `dataModel` のノード・接続関係変更**: `dgm:ptLst` / `dgm:cxnLst` において論理ノード（`node`）・`sibTrans`/`parTrans`・親子接続（`parentNodeId` 指定の階層追加/削除を含む）・`pres` サブツリー（`presOf` / `presParOf` / `circ1..circN` 等の連番 `presName` / `presStyleIdx` / `presStyleCnt`）を一貫更新。
   - **(2) `layoutDef` に基づくレイアウト再計算**: 対象 SmartArt の `p:graphicFrame` のみを抽出した隔離 PPTX から既存 `drawing*.xml` と `dsp:dataModelExt` を除去し、`DIAGRAM_IGNORE_EXTDRAWINGS=1` 付きで LibreOffice `pptx -> odp -> pptx` を実行すると、LibreOffice C++ Diagram エンジン（`oox/source/drawingml/diagram/`）が `dgm:layoutDef` を評価して新幾何の `<p:sp>` 群を出力することを実証。
   - **(3) 描画キャッシュの再生成・同期**: 再計算された `<p:sp>` 群を `p:graphicFrame/p:xfrm/a:off` 相対座標へ変換し、DFS 順で `pres` `modelId` を対応付けて `<dsp:drawing>`（`ppt/diagrams/drawing*.xml`）へ再構成し、元 PPTX に書き戻す（未存在時は `.rels` と `[Content_Types].xml` へ正規登録）。
   - **(4) OOXML としての保存整合性**: 元の `p:graphicFrame`・`dgm:relIds`・`layout*.xml`・`colors*.xml`・`quickStyle*.xml` を 100% 保持し、孤立画像参照（`r:embed`）を除去。`verify` の `package_structure` / `archive_security` / `relationship_ids` / `layer_visual_consistency` 全合格を確認。
   - **(5) 保存後の再読み込み・再編集・LibreOffice 描画**: 保存後に `artifact_read_range` で SmartArt ノード構造が取得でき、追加ノードへの `pptx.smartart.update_node_text` 再編集・連続 `add_or_remove_node` 削除・通常 LibreOffice PDF/PNG 描画（`DIAGRAM_IGNORE_EXTDRAWINGS` なし）まで破綻なく成立することを確認。
   - **(6) 既存 PowerPoint 生成ファイルとの互換性**: 実 PowerPoint 生成 `smartart-simple.pptx`（`venn1`）で 4→5 ノード追加（正五角形配置＋外部放射テキストボックス 10 図形生成）→追加ノードの `update_node_text`（`"Omega"`→`"Zeta"`）→`"def"` 削除→通常 LibreOffice 描画・`verify` 合格→`chMax=7` 超過（8 ノード目）の安全拒否（終了コード 4）まで全工程を確認。※実 Microsoft PowerPoint デスクトップアプリでの再開封・再編集は Linux 環境制約のため **`UNVERIFIED`**。

### 3.2 確定した対応／非対応図種マトリクス

| 図種カテゴリ | 対象レイアウト・条件 | 判定 | 採用エンジン・実装根拠 |
| --- | --- | --- | --- |
| **Venn 図（重畳円＋外部テキスト）** | `venn1` 等（計算可能な `dgm:layoutDef` を保持、`chMax` 範囲内） | **対応済み**（実 PowerPoint `smartart-simple.pptx` 検証済） | `libreoffice_layout_def`（`DIAGRAM_IGNORE_EXTDRAWINGS=1` 再計算＋`drawing*.xml` 同期） |
| **循環図（Cycle）** | `cycle4` 等（`alg="cycle"` 等の計算可能 `dgm:layoutDef`） | **対応済み** | `libreoffice_layout_def` |
| **ピラミッド図（Pyramid）** | `pyramid1` 等（`alg="pyra"` 等の計算可能 `dgm:layoutDef`） | **対応済み** | `libreoffice_layout_def` |
| **マトリクス / スネーク図（Matrix）** | `matrix1` 等（`alg="snake"` 等の計算可能 `dgm:layoutDef`） | **対応済み** | `libreoffice_layout_def` |
| **階層図（Hierarchy）** | `hierarchy1` 等（`parentNodeId` 指定による子ノード増減、計算可能 `dgm:layoutDef`） | **対応済み** | `libreoffice_layout_def` |
| **線形リスト・線形プロセス** | `vList*`, `hList*`, `bList*`, `lList*`, `process*`, `chevron*`, `arrow*` | **対応済み** | 計算可能 `layoutDef` 時は `libreoffice_layout_def`；スタブ `layoutDef` 時は決定論的 1D リフロー（`linear_reflow`、`sibTrans` 矢印同期含む） |
| **非対応境界（技術的根拠確定分のみ）** | (1) `dgm:layoutDef` の `<dgm:chMax>` 上限超過（例: `venn1` の 8 ノード目）、(2) 計算可能アルゴリズムを含まない空/スタブ `layoutDef` を持つ非線形図種、(3) LibreOffice 再計算後に全論理ノードのテキスト/図形が再現できない特殊レイアウト | **設計上許容された非対応** | `classify_smartart_layout` / `_recalculate_smartart_drawing_via_libreoffice` が検証し、`UnsupportedByFormatError`（終了コード 4 → API `unsupported_by_format`）で非破壊拒否 |

- 検証テスト: `server/tests/artifact_doc_worker_test.py` (`test_real_smartart_updates_data_and_cached_drawing`, `test_smartart_add_or_remove_node_supported_families_and_limits`) — **`VERIFIED (REAL RUNTIME)`**（実 Microsoft PowerPoint デスクトップでの開封確認は **`UNVERIFIED`**）

---

## 4. 全 14 形式＋軽量リッチ回答 操作単位棚卸し表

### 4.1 共通基盤・横断操作

| 操作 / 機能 | ステータス | 実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- |
| `artifact_read_range` 大規模ファイル安全・部分読み取り（`MCP-05`） | **対応済み** | `server/src/artifacts/artifact-service.ts` (`openPinnedBlobMeta`, `readByteRangeFromBlob`, `streamLineRangeFromBlob`, `streamCsvRangeFromBlob`, `readRange`), `server/src/artifacts/document-worker.ts` (zero-copy immutable blob path input), `server/scripts/artifact_doc_worker.py` (`read_workbook_range` `XML.iterparse`, DOCX `word/document.xml` `XML.iterparse`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`: 40,000 行テキスト・バイトオフセット・40,000 行 CSV ストリーミング読取＋Base ChatUI 非稼働時ガード検証; `artifact_doc_worker_test.py`: 250 行 XLSX / 250 段落 DOCX ストリーミング読取) |
| `artifact_render` 領域指定描画（`region: { x, y, width, height, unit?: 'norm' \| 'px' \| 'pt' }`） | **対応済み** | `server/src/artifacts/types.ts` (`RenderRegion`), `server/src/artifacts/artifact-service.ts` (`renderPng`), `server/src/artifacts/document-worker.ts`, `server/src/mcp/builtin-artifact-mcp.ts` (`artifact_render`), `server/src/routes/file-routes.ts` (`GET /api/files/:artifactId/render`), `server/scripts/artifact_doc_worker.py` (`crop_png_region`), `server/scripts/artifact_web_renderer.mjs` (`computeClip`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py` `test_csv_table_png_render_and_region_cropping_across_formats`, `builtin-artifact-mcp.test.ts` Full Runtime テスト) |
| 能力 API（`artifact_capabilities` 3 プロファイル自動判定・理由付き返却） | **対応済み** | `server/src/artifacts/adapters/registry.ts`, `server/src/artifacts/resource-governor.ts`, `server/src/artifacts/artifact-service.ts` (`getCapabilities`) | `VERIFIED (REAL RUNTIME)` (`artifact-capabilities.test.ts`) |
| 外部ワーカー隔離（`bwrap --unshare-all --unshare-net --die-with-parent`・`/etc/libreoffice` RO マウント・RLIMIT・Pss/RSS 監視・タイムアウト・Zip Bomb/XXE 拒否） | **対応済み** | `server/src/artifacts/sandbox-worker.ts`, `server/src/artifacts/resource-governor.ts`, `server/scripts/artifact_doc_worker.py` (`validate_package`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts` strict `bwrap` 実稼働テスト: Python＋LibreOffice＋pandoc＋qpdf を `sandboxMode='strict'` / `allowUnsandboxedDocWorkers=false` で実行合格; `sandbox-and-drafts.test.ts`; `artifact_doc_worker_test.py`) |
| 3 プロファイル導入スクリプト（`full` / `compact` / `base`） | **対応済み** | `deploy/setup-doc-runtime.sh`, `server/src/artifacts/resource-governor.ts` (`detectRuntimeProfile`) | `VERIFIED (REAL RUNTIME)` (`doc-skills-and-runtime.test.ts`, `.github/workflows/ci-deploy.yml`) |

### 4.2 PPTX（`FUNC-01`）

| 操作 | ステータス | 実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- |
| `create` / `structure` / `read_range` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`create_presentation`, `pptx_structure`, `pptx_read_range`, `extract_pptx_slide_layers`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `pptx.set_shape_text`（複数段落・複数ラン・インライン書式・改行・グループ内図形対応） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_presentation`, `_set_pptx_txbody`, `find_pptx_shape_with_parent`) | `VERIFIED (REAL RUNTIME)` (`test_pptx_advanced_multi_run_rich_style_non_contiguous_group_and_scaled_ungroup`) |
| `pptx.set_shape_style`（単色/グラデーション/透過塗り・線種/破線・文字色/下線/取消線/CJK フォント・段落配置/行間/箇条書き/余白・影/光彩/ぼかし・反転） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_presentation`, `_apply_pptx_shape_style`) | `VERIFIED (REAL RUNTIME)` (`test_pptx_advanced_multi_run_rich_style_non_contiguous_group_and_scaled_ungroup`) |
| `pptx.add_shape`（20 種以上のプリセット図形＋初期テキスト・書式）／`pptx.remove_shape` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`PPTX_PRESET_SHAPES`, `edit_presentation`) | `VERIFIED (REAL RUNTIME)` (`test_pptx_advanced_multi_run_rich_style_non_contiguous_group_and_scaled_ungroup`) |
| `pptx.set_shape_bounds`（プレースホルダー安全・浮動小数点 pt 座標・回転対応） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_presentation`) | `VERIFIED (REAL RUNTIME)` (`test_pptx_advanced_multi_run_rich_style_non_contiguous_group_and_scaled_ungroup`) |
| `pptx.move_shape`（Z 順 `front`/`back`/`forward`/`backward`/数値インデックス） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_presentation`) | `VERIFIED (REAL RUNTIME)` (`test_pptx_advanced_multi_run_rich_style_non_contiguous_group_and_scaled_ungroup`) |
| `pptx.group_shapes`（非連続図形グループ化）／`pptx.ungroup_shapes`（アフィン変換展開: 拡縮・平行移動・反転・回転合成） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_presentation`) | `VERIFIED (REAL RUNTIME)` (`test_pptx_advanced_multi_run_rich_style_non_contiguous_group_and_scaled_ungroup`) |
| `pptx.add_image` / `pptx.add_table` / `pptx.set_table_cell`（複数ラン・セル書式） | **部分実装**（画像は PNG/JPEG 対応） | `server/scripts/artifact_doc_worker.py` (`edit_presentation`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `pptx.add_slide` / `pptx.reorder_slide` / `pptx.remove_slide` / `pptx.set_notes` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_presentation`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `pptx.smartart.get_structure` / `pptx.smartart.update_node_text`（`dataModel`＋`drawing` 同時同期） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_smartart_text`) | `VERIFIED (REAL RUNTIME)` (`test_real_smartart_updates_data_and_cached_drawing`, `test_smartart_add_or_remove_node_supported_families_and_limits`) |
| `pptx.smartart.add_or_remove_node`（LibreOffice `DIAGRAM_IGNORE_EXTDRAWINGS=1` により Venn・循環・ピラミッド・マトリクス・階層＋線形リスト/プロセス対応；`chMax` 超過やスタブ非線形 `layoutDef` のみ `unsupported_by_format`） | **部分実装**（第 3 節の調査確定範囲・`chMax` 保護） | `server/scripts/artifact_doc_worker.py` (`classify_smartart_layout`, `_smartart_mutate_data_model`, `_recalculate_smartart_drawing_via_libreoffice`, `edit_smartart_add_or_remove_node`) | `VERIFIED (REAL RUNTIME)` (`test_smartart_add_or_remove_node_supported_families_and_limits`；PowerPoint デスクトップ再開封確認は `UNVERIFIED`) |
| `chart.create` / `update_title_and_legend` / `update_series_data`（埋込 XLSX＋キャッシュ同時同期） / `update_series_style` / `add_or_remove_series` | **部分実装**（棒/縦棒/折線/円/ドーナツ/面/散布/複合・第 2 軸対応；3D 特殊曲面等は非対応） | `server/scripts/artifact_doc_worker.py` (`edit_chart`) | `VERIFIED (REAL RUNTIME)` (`test_pptx_chart_updates_match_embedded_workbook`) |
| `render_png`（領域指定対応） / `export:pdf` / `export:png` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`render_presentation_layer`, `render_office`, `crop_png_region`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `verify`（OOXML 構造・文字溢れ・枠外・重なり・任意スライド指定可能なサーバー側レイヤー分解 SSIM/MAE 4 状態検証） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`verify_pptx_text_overflow`, `verify_pptx_layer_visual_consistency`, `verify_office`), `server/src/mcp/builtin-artifact-mcp.ts` (`artifact_verify`), `server/src/routes/file-routes.ts` | `VERIFIED (REAL RUNTIME)` (`test_pptx_visual_consistency_arbitrary_slides_and_resource_budgets`, `test_office_verification_detects_pptx_overflow_docx_layout_and_xlsx_truncation`, `builtin-artifact-mcp.test.ts` Full Runtime＋strict `bwrap` テスト) |
| レイヤー分離キャンバス直接編集 UI（`PptxModule.tsx`） | **部分実装**（PR 3A の基本操作を実装） | `web/src/components/ArtifactWorkspace/modules/PptxModule.tsx`（PR 3A） | PR 3A 検証ゲート対象 |

### 4.3 DOCX（`FUNC-02`）

| 操作 | ステータス | 実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- |
| `create` / `structure` / `read_range` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`create_word_document`, `docx_structure`, `docx_read_range`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `docx.set_paragraph_text`（複数ラン・`runIndex`・リッチ `runs`・`\n`→`<w:br/>`・保護ノード非破壊ガード） | **部分実装**（保護ノード含む段落は安全拒否） | `server/scripts/artifact_doc_worker.py` (`edit_word_document`, `_set_word_paragraph_runs`) | `VERIFIED (REAL RUNTIME)` (`test_docx_advanced_multi_run_direct_styles_lists_and_tables`, `test_docx_edits_word_parts_and_preserves_unrelated_xml`) |
| `docx.set_paragraph_style`（既存スタイル＋`Heading1..9` 自動補完＋直接段落書式: 整列・前後間隔・行間・インデント・背景網掛け・罫線・改頁制御） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`_apply_word_paragraph_props`, `_read_word_styles_readonly`) | `VERIFIED (REAL RUNTIME)` (`test_docx_advanced_multi_run_direct_styles_lists_and_tables`) |
| `docx.set_run_style`（`runIndex` 省略時は全非保護ラン適用、太字/斜体/下線/取消線/色/ハイライト/網掛け/上付下付/サイズ/フォント） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`_apply_word_run_props`) | `VERIFIED (REAL RUNTIME)` (`test_docx_advanced_multi_run_direct_styles_lists_and_tables`) |
| `docx.set_list`（`bullet`/`decimal`/`lowerLetter`/`upperRoman`/`none`・`word/numbering.xml` 自動生成） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`_ensure_word_numbering`, `edit_word_document`) | `VERIFIED (REAL RUNTIME)` (`test_docx_advanced_multi_run_direct_styles_lists_and_tables`) |
| `docx.add_paragraph`（`insertAt`・`runs`・直接書式）／`docx.remove_paragraph` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_word_document`) | `VERIFIED (REAL RUNTIME)` (`test_docx_advanced_multi_run_direct_styles_lists_and_tables`) |
| `docx.add_table` / `docx.set_table_cell`（複数ラン・改行・背景網掛け・垂直位置・幅・文字書式） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_word_document`) | `VERIFIED (REAL RUNTIME)` (`test_docx_advanced_multi_run_direct_styles_lists_and_tables`) |
| `docx.add_image`（PNG/JPEG） / `docx.set_page_size` / `docx.set_page_layout` / `docx.patch_xml_text` | **部分実装**（画像は PNG/JPEG） | `server/scripts/artifact_doc_worker.py` (`edit_word_document`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `docx.add_header_footer`（`sectionIndex`/`overwrite`） / `docx.edit_header_footer` / `docx.add_footnote` / `docx.edit_footnote`（複数ラン対応） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_word_document`) | `VERIFIED (REAL RUNTIME)` (`test_docx_edits_word_parts_and_preserves_unrelated_xml`) |
| `render_png`（領域指定対応） / `export:pdf` / `export:md` / `export:html` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`render_word`, `export_word`, `crop_png_region`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `verify`（OOXML 構造・余白溢れ・空白ページ・過大埋込画像・リンク整合） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`verify_docx_layout_quality`, `verify_document`) | `VERIFIED (REAL RUNTIME)` (`test_office_verification_pptx_overflow_ssim_docx_layout_xlsx_truncation`) |
| Tiptap 直接編集 UI（`DocxModule.tsx`） | **部分実装**（PR 3A の基本操作を実装） | `web/src/components/ArtifactWorkspace/modules/DocxModule.tsx`（PR 3A） | PR 3A 検証ゲート対象 |

### 4.4 XLSX（`FUNC-03`）

| 操作 | ステータス | 実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- |
| `create` / `structure` / `read_range`（LibreOffice 評価オプション付） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`create_workbook`, `xlsx_structure`, `xlsx_read_range`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `xlsx.set_cell` / `xlsx.set_formula`（依存数式 `<v>` 消去＋`fullCalcOnLoad="1"`＋`calcChain` 3 箇所整合除去） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_workbook`, `remove_calc_chain`) | `VERIFIED (REAL RUNTIME)` (`test_xlsx_clears_formula_cache_and_all_chain_registrations`) |
| `xlsx.set_cell_style`（`xl/styles.xml` 新規スタイル生成: フォント/塗り/罫線/配置/折返し/回転/表示形式＋範囲一括適用） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`allocate_workbook_style_index`, `edit_workbook`) | `VERIFIED (REAL RUNTIME)` (`test_xlsx_advanced_rich_cell_style_conditional_formats_validation_and_sheet_ops`) |
| `xlsx.add_conditional_format`（2/3 色スケール・`dataBar`・`cellIs` 全演算子・`expression`・`top10`・`aboveAverage`・`duplicateValues`・`uniqueValues`＋`dxf` 書式割当） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`allocate_workbook_dxf`, `edit_worksheet_option`) | `VERIFIED (REAL RUNTIME)` (`test_xlsx_advanced_rich_cell_style_conditional_formats_validation_and_sheet_ops`) |
| `xlsx.set_data_validation`（インラインリスト・範囲数式リスト・数値/日付/テキスト長/カスタム式・入力/エラーメッセージ） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_worksheet_option`) | `VERIFIED (REAL RUNTIME)` (`test_xlsx_advanced_rich_cell_style_conditional_formats_validation_and_sheet_ops`) |
| `xlsx.set_merge` / `xlsx.set_auto_filter` / `xlsx.set_column_width` / `xlsx.set_row_height` / `xlsx.set_freeze_panes` / `xlsx.set_page_setup`（余白・印刷範囲対応） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_worksheet_option`) | `VERIFIED (REAL RUNTIME)` (`test_xlsx_advanced_rich_cell_style_conditional_formats_validation_and_sheet_ops`, `test_xlsx_edits_sheet_options_and_preserves_other_cells`) |
| `xlsx.mutate_rows` / `xlsx.mutate_columns`（ブック横断参照書換・ピボット/構造化テーブル/配列数式交差時 422 拒否） | **部分実装**（保護構造交差時は設計通り 422 拒否） | `server/scripts/artifact_doc_worker.py` (`mutate_sheet_grid`) | `VERIFIED (REAL RUNTIME)` (`test_spreadsheet_mutation_moves_cross_sheet_references`, `test_spreadsheet_mutation_refuses_array_formulas`) |
| `xlsx.add_sheet` / `xlsx.duplicate_sheet` / `xlsx.reorder_sheet` / `xlsx.rename_sheet` / `xlsx.remove_sheet`（非空シート対応・他シート参照保護） / `xlsx.remove_empty_sheet` / `xlsx.set_sheet_visibility` / `xlsx.set_defined_name`（シートローカル・数式対応） | **部分実装**（参照中/最終可視シートは保護拒否） | `server/scripts/artifact_doc_worker.py` (`update_sheet_metadata`) | `VERIFIED (REAL RUNTIME)` (`test_xlsx_advanced_rich_cell_style_conditional_formats_validation_and_sheet_ops`, `test_xlsx_renames_references_and_removes_an_empty_sheet`) |
| `chart.*`（5 操作群） | **部分実装**（棒/縦棒/折線/円/ドーナツ/面/散布/複合・第 2 軸対応） | `server/scripts/artifact_doc_worker.py` (`edit_chart`) | `VERIFIED (REAL RUNTIME)` (`test_xlsx_chart_updates_match_sheet_cells`) |
| `render_png`（領域指定対応） / `export:pdf` / `export:png` / `export:csv` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`render_workbook`, `export_workbook`, `crop_png_region`) | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `verify`（OOXML 構造・LibreOffice 数式 4 区分評価・参照エラー・文字切れ/`###` 検証） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`verify_workbook_formulas`, `verify_xlsx_text_truncation`, `verify_document`) | `VERIFIED (REAL RUNTIME)` (`test_office_verification_pptx_overflow_ssim_docx_layout_xlsx_truncation`, `test_verification_reports_structural_findings_and_unverified_checks`) |
| レガシー `.xls` 編集・変換 | **設計上許容された非対応** | `server/src/artifacts/adapters/registry.ts` (`documentFormatConstraint`) | `VERIFIED (REAL RUNTIME)` (`artifact-capabilities.test.ts`) |
| 2D 仮想グリッド直接編集 UI（`GridModule.tsx`） | **部分実装**（PR 3A の基本操作を実装） | `web/src/components/ArtifactWorkspace/modules/GridModule.tsx`（PR 3A） | PR 3A 検証ゲート対象 |

### 4.5 CSV / TSV（`FUNC-04`）

| 操作 | ステータス | 実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- |
| `create` / `get_structure` / `read_range` / `edit`（セル・行・列・範囲・一括置換、Pure-JS） | **対応済み** | `server/src/artifacts/adapters/csv-adapter.ts` (`CsvAdapter`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`, `artifact-core-durability.test.ts`) |
| `verify`（文字コード/BOM/NUL 検査・引用符閉鎖・列数整合、Pure-JS） | **対応済み** | `server/src/artifacts/adapters/csv-adapter.ts` (`CsvAdapter.verify`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `export:xlsx`（Pure-JS OOXML `.xlsx` 生成・`Base ChatUI` 稼働・先頭ゼロ/数式文字列の安全エスケープ）／`export:json` / `export:csv` / `export:tsv` | **対応済み** | `server/src/artifacts/adapters/csv-adapter.ts` (`buildXlsxFromRows`, `exportAs`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`: Base ChatUI 出力＋Full Runtime Python/LibreOffice 検証合格) |
| `render_png`（表 PNG 描画・CSV/TSV 切替・CJK フォント・領域指定対応、Compact/Full Runtime） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`render_csv_table`, `crop_png_region`), `server/src/artifacts/artifact-service.ts` (`renderPng`) | `VERIFIED (REAL RUNTIME)` (`test_csv_table_png_render_and_region_cropping_across_formats`, `builtin-artifact-mcp.test.ts` Full Runtime テスト) |
| 2D 仮想グリッド直接編集 UI（`GridModule.tsx`） | **部分実装**（PR 3A の基本操作を実装） | `web/src/components/ArtifactWorkspace/modules/GridModule.tsx`（PR 3A） | PR 3A 検証ゲート対象 |

### 4.6 PDF（`FUNC-05`）

| 操作 | ステータス | 実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- |
| `create`（新規生成＋複数 PDF 結合 `sourceArtifactIds`） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`create_pdf`), `server/src/artifacts/document-worker.ts` | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| `structure`（頁数・寸法・回転・メタデータ・目次・注釈・フォーム項目・`pageContentHash`・暗号化 PDF の非クラッシュ解析）／`read_range` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`pdf_structure`, `pdf_read_range`) | `VERIFIED (REAL RUNTIME)` (`test_pdf_structure_encryption_diff_verification_and_rich_overlays`) |
| `pdf.rotate_page` / `pdf.reorder_pages`（ネスト `/Pages` ツリー対応） / `pdf.remove_page` / `pdf.add_note` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`edit_pdf`, `_flatten_pdf_pages`) | `VERIFIED (REAL RUNTIME)` (`test_pdf_structure_encryption_diff_verification_and_rich_overlays`, `artifact_doc_worker_test.py`) |
| `pdf.add_overlay`（複数行自動折返しテキスト・CJK フォント・`highlight`・`rect`・`line`・`stamp`・`image`・回転・透過・左上原点座標対応） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`_draw_pdf_overlay`, `edit_pdf`) | `VERIFIED (REAL RUNTIME)` (`test_pdf_structure_encryption_diff_verification_and_rich_overlays`) |
| `verify`（`qpdf --check` 構造検証・テキスト抽出検証・暗号化検出・前版とのテキスト/幾何/描画 SSIM・MAE 差分検証 `pdf_diff`） | **対応済み** | `server/scripts/artifact_doc_worker.py` (`_verify_pdf`), `server/src/artifacts/artifact-service.ts` (`verifyArtifact`) | `VERIFIED (REAL RUNTIME)` (`test_pdf_structure_encryption_diff_verification_and_rich_overlays`, `builtin-artifact-mcp.test.ts` Full Runtime テスト) |
| `render_png`（`pdftoppm`＋領域指定対応） / `export:png` / `export:txt` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`render_pdf`, `export_pdf`, `crop_png_region`) | `VERIFIED (REAL RUNTIME)` (`test_csv_table_png_render_and_region_cropping_across_formats`, `artifact_doc_worker_test.py`) |
| 既存本文の実削除・置換・リフロー（`edit_body_reflow` / `pdf.delete_text` / `pdf.reflow_text`） | **設計上許容された非対応** | `server/src/artifacts/adapters/registry.ts`, `server/scripts/artifact_doc_worker.py` (`UnsupportedByFormatError`) | `VERIFIED (REAL RUNTIME)` (`test_pdf_structure_encryption_diff_verification_and_rich_overlays`, `artifact-capabilities.test.ts`) |
| 閲覧特化 UI（`PdfModule.tsx`、直接編集 UI は設計上非提供） | **部分実装**（PR 3A の基本操作を実装） | `web/src/components/ArtifactWorkspace/modules/PdfModule.tsx`（PR 3A） | PR 3A 検証ゲート対象 |

### 4.7 画像・SVG・HTML・Markdown・コード・Diff・Mermaid・動画/音声・Binary・軽量リッチ回答

| 形式 | 操作 | ステータス | 実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- | --- |
| **画像（`FUNC-06`）** | `create` / `structure` / `verify` / `render_png`（領域指定対応） / `export:png\|jpg\|jpeg\|webp` / `image.crop\|resize\|rotate\|brightness\|annotate\|composite` | **対応済み** | `server/scripts/artifact_doc_worker.py` (`handle_image`, `crop_png_region`), `server/src/artifacts/adapters/registry.ts` | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`) |
| **SVG（`FUNC-07`）** | 制作・構造・範囲・ソース／要素編集、XML・静的検証、Chromium の図形／テキスト検証、PNG | **対応済み**（検査領域・予算は下表） | `svg-adapter.ts`、`markup-edit.ts`、`svg-verifier.ts`、`artifact_web_verify.mjs` | `artifact-structure-edits.test.ts`、`builtin-artifact-mcp.test.ts`（strict bwrap） |
| **HTML（`FUNC-08`）** | ソース・パッチ・DOM 編集、永続依存、CSS セレクターによる対象再解決、構文検証・実ブラウザ CSP／依存検証、PNG | **対応済み**（実ブラウザは Full Runtime） | `html-adapter.ts`、`html-select.ts`、`markup-edit.ts`、`artifact_web_verify.mjs` | `artifact-structure-edits.test.ts`、`builtin-artifact-mcp.test.ts`（strict bwrap） |
| **Markdown（`FUNC-09`）** | `create` / `get_structure` / `read_range` / 全文・範囲・セクション・構文木編集 / `verify`（見出し段跳び・重複スラッグ・空リンク・アンカー切れ・フェンス閉鎖） | **対応済み** | `server/src/artifacts/adapters/markdown-adapter.ts` (`MarkdownAdapter`) | `VERIFIED (REAL RUNTIME)` (`artifact-structure-edits.test.ts`、`builtin-artifact-mcp.test.ts`) |
| **Markdown（`FUNC-09`）** | `export:html`（実 CommonMark/GFM レンダリング・`<pre>` スタブ撤去・Pure-JS） / `export:txt` | **対応済み** | `server/src/artifacts/adapters/markdown-adapter.ts` (`renderMarkdownToHtmlDocument`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| **Markdown（`FUNC-09`）** | `export:pdf`（Full: Chromium `page.pdf` / Compact: Pandoc+LibreOffice） / `export:docx`（Pandoc＋`python-docx` フォールバック） / `render_png`（領域指定対応） | **対応済み** | `server/scripts/artifact_web_renderer.mjs`, `server/scripts/artifact_doc_worker.py` (`export_markdown`), `server/src/artifacts/document-worker.ts`, `server/src/artifacts/artifact-service.ts` | `VERIFIED (REAL RUNTIME)` (`test_markdown_export_to_docx_and_pdf`, `builtin-artifact-mcp.test.ts` Full Runtime テスト) |
| **コード/テキスト（`FUNC-10`）** | `create` / `get_structure` / `read_range` / `edit`（範囲置換・検索置換・パッチ） / `verify`（UTF-8/NUL・JSON・YAML の構文・名前空間付き XML の整形式。DTD 依存 XML は未検証） | **検証は部分実装**（下表の範囲） | `server/src/artifacts/adapters/code-adapter.ts` (`CodeAdapter`), `server/src/artifacts/adapters/xml-validator.ts` | `VERIFIED (REAL RUNTIME)` (`adapter-verification.test.ts`, `artifact-core-durability.test.ts`) |
| **Diff（`FUNC-11`）** | `create` / `get_structure` / `read_range` / ソース・ハンク置換／削除 / `verify`（パッチ構文検査） | **対応済み** | `server/src/artifacts/adapters/diff-adapter.ts` (`DiffAdapter`) | `VERIFIED (REAL RUNTIME)` (`artifact-structure-edits.test.ts`、`artifact-core-durability.test.ts`) |
| **Mermaid（`FUNC-12`）** | `create` / `get_structure` / `read_range` / ソース・フローチャート構造編集 / `verify`（Base: 行番号付静的検査＋Full: 実 `mermaid.parse()` 構文エラー行番号検証） | **対応済み**（構造操作は `flowchart` / `graph`） | `server/src/artifacts/adapters/mermaid-adapter.ts` (`MermaidAdapter`), `server/scripts/artifact_web_renderer.mjs` (`action: 'verify'`), `server/src/artifacts/artifact-service.ts` (`verifyArtifact`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`: Base 静的検査＋Full Runtime 実 `mermaid.parse()` テスト) |
| **Mermaid（`FUNC-12`）** | `export:svg`（実 `mermaid.render()` SVG 出力） / `export:png` / `render_png`（領域指定対応、Full Runtime） | **対応済み** | `server/scripts/artifact_web_renderer.mjs`, `server/src/artifacts/artifact-service.ts` (`exportArtifact`, `renderPng`) | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts` Full Runtime テスト) |
| **動画/音声（`FUNC-13`）** | `structure` / `verify` / `render_png`（映像フレーム＋領域指定対応；音声のみは `unsupported_by_format`） / `media.trim`（1 連続区間） | **部分実装**（音声の映像フレーム抽出・非対応コンテナは設計上 `unsupported_by_format`） | `server/scripts/artifact_doc_worker.py` (`handle_media`), `server/src/artifacts/adapters/registry.ts` | `VERIFIED (REAL RUNTIME)` (`artifact_doc_worker_test.py`, `artifact-capabilities.test.ts`) |
| **Binary（`FUNC-14`）** | `get_structure`（メタ・SHA-256 のみ）；`create` / `edit` / `target_pin` は非対応明示 | **設計上許容された非対応**（閲覧・DL・履歴復元のみ） | `server/src/artifacts/adapters/binary-adapter.ts` (`BinaryAdapter`) | `VERIFIED (REAL RUNTIME)` (`artifact-capabilities.test.ts`) |
| **軽量リッチ回答（`FUNC-15`）** | サーバー・MCP 5 ツール・静的/動的上限・循環検出・通常チャット履歴永続化（専用版管理・容量制限なし）・Artifact 明示保存（Pure-JS） | **対応済み**（チャット統合・共通描画・明示保存/送信を含む） | `server/src/rich/rich-content-service.ts`, `server/src/rich/rich-validator.ts`, `server/src/rich/rich-expr-evaluator.ts`, `server/src/routes/rich-routes.ts`, `web/src/components/shared-ui/*` | `VERIFIED (REAL RUNTIME)` (`rich-security-negative.test.ts`, `builtin-artifact-mcp.test.ts`, `artifact-limits-and-zip-safety.test.ts`, `artifact-and-rich-invariants.test.ts`) |

### 構造編集の操作契約

編集前の `artifact_get_structure` が返す要素・ブロック・ハンクに対し、`artifact_edit` の既存 Revision、冪等性、依存伝播、履歴の各検査を適用する。選択が不一致の場合は競合を返す。

| 設計書の操作 | API と選択条件 | 検証の根拠 |
| --- | --- | --- |
| SVG 図形・文字 | `svg.add_shape`、`svg.add_text`、`svg.set_text`。親 ID／構造インデックスを使う | SVG の名前空間、入れ子の同名タグ、属性値のエスケープを実ファイルの文字列と構造の両方で照合 |
| SVG 属性・スタイル・座標・階層 | `svg.set_attr`、`svg.set_style`、`svg.set_geometry`、`svg.insert_element`、`svg.replace_element`、`svg.remove_element`、`svg.move_element`。ID／インデックスと任意の期待 fingerprint を使う | 元の無関係な要素とコメントの保持、移動後の親要素、自己配下への移動拒否 |
| HTML ソース・パッチ・DOM | `replace_source`、`replace_range`、`html.apply_patch`、`html.set_attr`、`html.set_text`、`html.insert_element`、`html.replace_element`、`html.remove_element`、`html.move_element`。ブラウザに対応した CSS セレクターで対象を再解決 | `parse5` の位置に基づく部分更新、void 要素、入れ子、追加依存、期待 Revision 競合 |
| Markdown セクション・範囲・全文・構造 | `replace_source`、`replace_range`、`markdown.replace_section`、`markdown.insert_block`、`markdown.replace_block`、`markdown.remove_block`、`markdown.move_block`、`markdown.set_heading`、`markdown.set_code_block`、`markdown.set_table_cell` | CommonMark/GFM 構文木の位置を使用。フェンス内の見出しを対象外とし、Setext 見出しと表セルの区切りを検証 |
| Diff ハンク・ソース | `replace_source`、`diff.replace_hunk`、`diff.remove_hunk`。ファイル／ハンクインデックスまたは既存ヘッダー・ハッシュ | `diff` パーサーで前後を解析し、追加／削除行数と後続ハンクの新側座標を検証 |
| Mermaid ソース・ノード・エッジ・グループ | `replace_source`、`replace_range`、`mermaid.add_node`、`set_node`、`remove_node`、`move_node`、`add_edge`、`set_edge`、`remove_edge`、`add_group`、`set_group`、`remove_group`、`move_group`。構造編集はフローチャートのノード・エッジ・subgraph を対象にする | 構造、既存コメント、入れ子、連結エッジを Pure-JS テストで確認。保存後のソースを strict bwrap 実行の Mermaid パーサーで再解析 |

実行入口は `artifact-structure-edits.test.ts` と `builtin-artifact-mcp.test.ts`。構造編集の内容は既存の保存トランザクションを経由するため、PR 1 の Revision 管理、依存伝播、IPC／ACP 境界に専用の変更はない。

### YAML・XML・SVG・HTML の検証範囲

`artifact_verify` は対象 Revision の不変ブロブを検査する。下表の形式では、全チェックが `passed` なら `ok: true`、`failed` または `unverified` があれば `ok: false` とする。`coverage: complete` は全チェックの判定が確定した状態で、失敗を含み得る。判定できない範囲があれば `partial` を返す。検証済みの範囲に失敗があり、別に未検証の範囲がある場合は `*_remaining` にその根拠を返す。

| チェック | 確認する範囲 | 未検証の範囲・実装 |
| --- | --- | --- |
| `yaml_syntax` | `yaml` による複数文書、ディレクティブ、スカラー・コレクション構文、重複スカラーキー、エイリアスの宣言順序 | 複合キーの一意性と未知タグの意味。AST 上で検査し、エイリアスの実体は展開しない。 `yaml-validator.ts` |
| `xml_syntax`、`svg_xml_syntax` | `saxes` による整形式と名前空間、Unicode 名、定義済み実体・文字参照。テキストと属性の未定義実体を検出 | UTF-8（ASCII 宣言を含む）の入力を対象とする。DTD を含む文書は読み込み・展開を行わず `unverified`。XML Schema などのスキーマ適合性は対象外。 `xml-validator.ts` |
| `svg_overlap`、`svg_bounds` | 子要素の SVG 属性変換を親から合成し、矩形と凸多角形の交差および `viewBox` からのはみ出しを検査。回転後の外接矩形が重なるだけのケースを分離軸で除外 | テキスト、曲線、ストローク、参照描画、入れ子 viewport、CSS・クリップ等は未検証。定義や非表示のサブツリーは除外する。最初の `viewBox` と同寸の軸平行矩形は交差検査で背景として扱う。 `svg-verifier.ts` |
| `svg_security` | パース済み属性のイベントハンドラ、危険なリンクスキーム、スクリプト・`foreignObject` | CSS、アニメーション、リンク先や埋め込みの内容は未検証。 `svg-verifier.ts` |
| `html_syntax` | `parse5` の HTML5 診断と明示された要素の必須終了タグ。省略可能なタグや断片入力を許容 | 要素のコンテンツモデルとブラウザが診断なしに修復する全ケースの適合性は判定対象外。 `html-validator.ts` |
| `html_relative_refs`、`html_csp` | パース後の静的 URL と一部 CSS の `url()`・`@import`・フォントを、版の依存マニフェストと既存ビューアの応答ヘッダーに照合。相対画像は版に存在していてもビューアの CSP で遮断される | JavaScript の実行、追加の meta CSP と適用順序、`srcset` の候補選択、`base` の解決、未対応 CSS などは `unverified`。この検査のためのネットワーク読込は行わない。 `html-validator.ts`、`sandbox-bridge.ts`、`file-routes.ts` |

Full Runtime と strict bwrap の構成では、静的検査に次のチェックを追加する。

| チェック | 確認する範囲 | 検証根拠 |
| --- | --- | --- |
| `svg_browser_overlap`、`svg_browser_bounds` | Chromium の計算済み CSS、座標変換、曲線と図形の塗り／ストローク、文字ごとの配置を使う。見えている領域をサンプリングし、画面上の重なりと viewBox 外を報告 | 曲線と文字の重なり、装飾された楕円の範囲外、CSS で非表示にした図形、対象セレクターを strict bwrap 内で検証 |
| `html_browser_dom`、`html_browser_execution`、`html_browser_csp` | 既存 CSP とズームブリッジを配信し、同じ `allow-scripts` iframe で実行。初期ロードと 350 ms 間の動的 DOM、スクリプトエラー、CSP 違反を観測 | スクリプトによる重複 ID と接続遮断を実 Chromium で確認 |
| `html_browser_dependencies` | 同じ Revision の依存マニフェストをオフラインで再生し、Chromium が選ぶ HTML・CSS 資源を照合 | CSS の `@import` を通じた欠落を実 Chromium で確認 |

`artifact_verify.options` の `selector`、`elementOffset`、`maxElements` は検査対象を制限する。SVG は `metrics.browser.next` が次のウィンドウの開始位置を返す。ブラウザ検証はソース最大 1,000,000 バイト、依存 24 MiB、SVG 参照比較候補 1,200、比較上限 25,000 組、HTML 依存再生最大 1,500 リクエスト。対象外のウィンドウ、枚数や予算の超過、フィルター／クリップ／マーカー等のピクセル単位判定を網羅できない場合は `partial` とする。結果は検査した描画条件と初期ロードの観測に適用する。

検証専用の予算は 512 KiB、深さ 128、12,000 ノード（HTML は要素とコメント、XML は要素）。YAML のマップ・フローコレクションは 1,024 項目、SVG の交差判定は 400 図形と 200 万回の射影、HTML の CSS 検査は 1 ブロック 32,768 UTF-16 コード単位まで。診断は最大 25 件に抑え、検出数は可能な範囲で維持する。入力サイズは Revision のブロブを読み込む前に確認する。この予算は `artifact_verify` の検査に適用する。

Node.js 24 の単発計測では、上限付近の YAML（511 KiB）で CPU 10 ms・ヒープ増分 0.73 MiB、XML（511 KiB）で 32 ms・0.59 MiB、HTML（約 488 KiB）で 132 ms・12.60 MiB。HTML 11,500 要素で 143 ms・16.51 MiB、重なりの多い SVG 350 矩形で 132 ms・6.76 MiB だった。16 MiB の入力はパーサーに渡さず `partial` を返した。ヒープ増分は呼び出し前後の差で、ピーク使用量とは異なる。

既存ビューアを Chromium で開き、応答ヘッダーと `sandbox="allow-scripts"` の組み合わせを確認した。インラインスクリプト、インライン CSS、`data:` 画像が動作し、相対 URL の画像・スタイル・スクリプトと `fetch()` はブラウザが遮断した。再現コマンドは `PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/chromium npm --workspace=server run test -- tests/adapter-verification.test.ts`。

---

## 5. 内蔵 MCP 21 ツール棚卸し（`MCP-01`〜`MCP-20`、`MCP-22`）

要件 ID `MCP-21`（旧 `rich_update`）は改訂版設計書に従い廃止（欠番）。

共通実装: `server/src/mcp/builtin-artifact-mcp.ts`, `server/src/mcp/mcp-service.ts`, `web/src/components/McpModal.tsx`

| ID | ツール名 | ステータス | 検証結果・区分 |
| --- | --- | --- | --- |
| `MCP-01` | `artifact_list` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-02` | `artifact_capabilities` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`artifact-capabilities.test.ts`, `builtin-artifact-mcp.test.ts`) |
| `MCP-03` | `artifact_create` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-04` | `artifact_get_structure` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-05` | `artifact_read_range`（大規模ファイル向けストリーミング・バイト部分読取・不変 Blob ゼロコピー入力・XLSX/DOCX `iterparse`） | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts` 大規模テキスト/CSV テスト＋Base ChatUI 非稼働時ガード検証; `artifact_doc_worker_test.py` `test_streaming_xlsx_and_docx_range_reads`) |
| `MCP-06` | `artifact_edit` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-07` | `artifact_batch_edit` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-08` | `artifact_render`（領域指定 `region` 対応） | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts` Full Runtime テスト) |
| `MCP-09` | `artifact_verify`（Code JSON/YAML/XML・SVG XML/viewBox/XSS/重なり・HTML 構文/相対参照/CSP・任意スライド PPTX 4 状態検証・DOCX/XLSX/PDF/CSV/MD/Mermaid 検証） | **検証は形式・項目ごとに適用範囲あり** | `VERIFIED (REAL RUNTIME)` (`adapter-verification.test.ts`, `builtin-artifact-mcp.test.ts` Base＋Full Runtime＋strict `bwrap` テスト; `artifact_doc_worker_test.py`) |
| `MCP-10` | `artifact_export` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts` Base＋Full Runtime＋strict `bwrap` テスト) |
| `MCP-11` | `artifact_history` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-12` | `artifact_restore` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`, `builtin-artifact-mcp.test.ts`) |
| `MCP-13` | `artifact_restore_bundle` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`, `builtin-artifact-mcp.test.ts`) |
| `MCP-14` | `edit_request_list` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-15` | `edit_request_get` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-16` | `edit_request_mark_applied` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-17` | `rich_capabilities` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-18` | `rich_validate` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`rich-security-negative.test.ts`, `builtin-artifact-mcp.test.ts`) |
| `MCP-19` | `rich_create` | **対応済み** | `VERIFIED (REAL RUNTIME)`＋`VERIFIED (MOCK / EMULATION)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-20` | `rich_get` | **対応済み** | `VERIFIED (REAL RUNTIME)`＋`VERIFIED (MOCK / EMULATION)` (`builtin-artifact-mcp.test.ts`) |
| `MCP-21` | `rich_update`（廃止） | **廃止（欠番）** | 改訂版設計書により撤去 |
| `MCP-22` | `rich_save_as_artifact` | **対応済み** | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`) |

---

## 6. 第 11 章 要件 ID トレーサビリティ（PR 2 時点・履歴記録）

> **履歴注記**: 本節は PR 2 完了時点の進捗スナップショットであり、当時「部分実装」「未実装」と記載されていた PR 3A〜PR 4 項目を含む最新の最終ステータス（全 111 有効要件・21 ツール・24 対象指定方式）は **§17.3・§18・§19** を正とする。

### A. アーキテクチャ・永続化・保存整合性・同期（`ARCH-01`〜`ARCH-15`）

| ID | ステータス | 計画 PR | 主実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- | --- |
| `ARCH-01` | **対応済み** | PR 1 | `server/src/artifacts/artifact-service.ts`, `server/src/routes/file-routes.ts`, `server/src/routes/project-routes.ts`, `server/src/mcp/builtin-artifact-mcp.ts` | `VERIFIED (REAL RUNTIME)` (`architecture-conformance.test.ts`) |
| `ARCH-02` | **対応済み** | PR 1 | `server/src/db/database.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`) |
| `ARCH-03` | **対応済み** | PR 1 | `server/src/files/artifacts.ts`, `server/src/files/link-resolver.ts`, `server/src/artifacts/artifact-service.ts` | `VERIFIED (REAL RUNTIME)` (`files-and-projects.test.ts`, `architecture-conformance.test.ts`) |
| `ARCH-04` | **対応済み** | PR 1 | `server/src/artifacts/artifact-service.ts`, `server/src/files/workspace.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`) |
| `ARCH-05` | **対応済み** | PR 1 | `server/src/artifacts/commit-recovery.ts`, `server/src/artifacts/artifact-service.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`) |
| `ARCH-06` | **対応済み** | PR 1 | `server/src/artifacts/idempotency-coordinator.ts`, `server/src/artifacts/artifact-service.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`) |
| `ARCH-07` | **対応済み** | PR 1 | `server/src/artifacts/blob-store.ts`, `server/src/artifacts/dep-propagation.ts`, `server/src/artifacts/batch-restore.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`) |
| `ARCH-08` | **部分実装**（サーバー側配信済み・`viewerCache.ts` は PR 3A 拡張予定） | PR 1 / 3A | `server/src/routes/file-routes.ts`, `web/src/utils/viewerCache.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-revision-reads.test.ts`, `viewer-cache.test.ts`) |
| `ARCH-09` | **部分実装**（サーバー `user_seq` 実装済み・`ws.ts` 再同期拡張は PR 3A） | PR 1 / 3A | `server/src/sync/hub.ts`, `web/src/api/ws.ts` | `VERIFIED (REAL RUNTIME)` (`concurrency-and-sync.test.ts`) |
| `ARCH-10` | **対応済み** | PR 1 / 2 | `server/src/artifacts/adapters/registry.ts`, `server/src/artifacts/adapters/*` | `VERIFIED (REAL RUNTIME)` (`architecture-conformance.test.ts` `NEG-02`) |
| `ARCH-11` | **部分実装**（PR 3A 共通シェルを実装。全起動経路は PR 3B） | PR 3A / 3B | `web/src/components/ArtifactWorkspace/*`（PR 3A） | PR 3A / 4 ゲート対象 |
| `ARCH-12` | **未実装**（PR 3B/4 移行・撤去対象） | PR 3B / 4 | `web/src/App.tsx`, `web/src/components/ArtifactViewerModal.tsx`（PR 4 撤去） | PR 3B / 4 ゲート対象 |
| `ARCH-13` | **対応済み** | PR 1 / 2 | `server/src/artifacts/render-cache.ts`, `server/src/artifacts/sandbox-worker.ts` | `VERIFIED (REAL RUNTIME)` (`sandbox-and-drafts.test.ts`, `builtin-artifact-mcp.test.ts` strict `bwrap` テスト) |
| `ARCH-14` | **対応済み** | PR 1 | `server/src/artifacts/undo-service.ts`, `server/src/artifacts/merge-policy.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`) |
| `ARCH-15` | **対応済み** | PR 1 / 2 | `server/src/acp/client-manager.ts`, `server/src/mcp/mcp-service.ts` | `VERIFIED (MOCK / EMULATION)` (`acp-transparency.test.ts`, `builtin-artifact-mcp.test.ts`)＋`UNVERIFIED`（実 `agy`: `scripts/verify-real-agy-artifact-mcp.mjs`） |

### B. 軽量リッチ UI・対象指定・ACP 透過性（`RICH-ARCH-01`〜`07`, `PIN-01`〜`06`, `RICH-01`〜`08`, `ACP-01`〜`02`）

| 区分 / ID | ステータス | 計画 PR | 主実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- | --- |
| `RICH-ARCH-02`, `03`, `05`, `06`, `07`（サーバー側） | **対応済み** | PR 1 / 2 | `server/src/rich/*`, `server/src/routes/rich-routes.ts`, `server/src/mcp/builtin-artifact-mcp.ts` | `VERIFIED (REAL RUNTIME)` (`rich-security-negative.test.ts`, `architecture-conformance.test.ts` `NEG-05`) |
| `RICH-ARCH-01`, `04` および `RICH-01`〜`08`（ブラウザ側描画・操作 UI） | **部分実装**（PR 3A 共通レンダラー実装、PR 3B チャット統合未実装） | PR 3A / 3B | `web/src/components/shared-ui/*`（PR 3A） | PR 3A / 3B ゲート対象 |
| `PIN-01`〜`PIN-06`（サーバー/MCP/再解決コア） | **部分実装**（サーバー・MCP 実装済み、UI パネルは PR 3A/3B） | PR 1 / 2 / 3A / 3B | `server/src/edit-requests/*`, `server/src/artifacts/adapters/*`, `server/src/mcp/builtin-artifact-mcp.ts` | `VERIFIED (REAL RUNTIME)` (`artifact-core-durability.test.ts`, `builtin-artifact-mcp.test.ts`) |
| `ACP-01`, `ACP-02` | **対応済み**（拡張モック検証済・実 `agy` 再現スクリプト提供済） | PR 2 | `server/src/acp/client-manager.ts`, `server/src/rich/rich-content-service.ts`, `scripts/verify-real-agy-artifact-mcp.mjs` | `VERIFIED (MOCK / EMULATION)` (`builtin-artifact-mcp.test.ts`, `acp-transparency.test.ts`)＋`UNVERIFIED`（実 `agy` バイナリ） |

### C. UI/UX・性能・セキュリティ・陰性自己テスト（`UX-01`〜`10`, `PERF-01`〜`06`, `SEC-01`〜`10`, `NEG-01`〜`11`）

| 区分 / ID | ステータス | 計画 PR | 主実装箇所 | 検証結果・区分 |
| --- | --- | --- | --- | --- |
| `UX-01`〜`UX-10` | **部分実装**（PR 3A プロトタイプ、5 解像度実測中；PR 3B/4 全体統合・監査対象） | PR 3A / 3B / 4 | `web/src/components/ArtifactWorkspace/*`, `web/src/components/shared-ui/*` | PR 3A / 3B / 4 ゲート対象（実機 iPhone 項目は `UNVERIFIED`） |
| `PERF-01`, `PERF-02`, `PERF-05` | **対応済み**（`artifact_read_range` ストリーミング/部分読取・ゼロコピー入力・不変 Revision 整合・リソース予算制御） | PR 1 / 2 | `server/src/artifacts/artifact-service.ts`, `server/src/artifacts/document-worker.ts`, `server/src/artifacts/resource-governor.ts`, `server/src/artifacts/sandbox-worker.ts`, `server/src/artifacts/blob-store.ts`, `server/scripts/artifact_doc_worker.py` | `VERIFIED (REAL RUNTIME)` (`builtin-artifact-mcp.test.ts`, `artifact_doc_worker_test.py`, `artifact-core-durability.test.ts`, `sandbox-and-drafts.test.ts`) |
| `PERF-03`, `PERF-04`, `PERF-06` | **未実装**（PR 3A/4 フロントエンド性能計画対象） | PR 3A / 4 | `web/src/components/shared-ui/*`, `web/src/utils/viewerCache.ts` | PR 3A / 4 ゲート対象 |
| `SEC-01`〜`SEC-06`, `SEC-09`（サーバー側）, `SEC-10` | **対応済み** | PR 1 / 2 | `server/src/artifacts/*`, `server/src/files/workspace.ts`, `server/src/mcp/builtin-artifact-mcp.ts`, `server/src/rich/rich-validator.ts`, `server/scripts/artifact_doc_worker.py` | `VERIFIED (REAL RUNTIME)` (`auth-and-rbac.test.ts`, `sandbox-and-drafts.test.ts`, `adapter-verification.test.ts`, `builtin-artifact-mcp.test.ts`, `rich-security-negative.test.ts`, `artifact_doc_worker_test.py`) |
| `SEC-07`, `SEC-08`（サーバー側静的/評価検証済・ブラウザ側実行経路は PR 3A） | **部分実装**（サーバー側対応済・ブラウザ側 PR 3A） | PR 1 / 3A | `server/src/rich/rich-validator.ts`, `server/src/rich/rich-expr-evaluator.ts` | `VERIFIED (REAL RUNTIME)` (`rich-security-negative.test.ts`) |
| `NEG-01`, `NEG-02`, `NEG-05`, `NEG-06`〜`NEG-11`（サーバー範囲） | **対応済み** | PR 1 / 2 | `server/tests/architecture-conformance.test.ts`, `server/tests/rich-security-negative.test.ts`, `server/tests/builtin-artifact-mcp.test.ts` | `VERIFIED (REAL RUNTIME)` (`architecture-conformance.test.ts`, `rich-security-negative.test.ts`) |
| `NEG-03`, `NEG-04`（UI 構成・旧モーダル撤去検査） | **未実装**（PR 3A/4 計画対象） | PR 3A / 4 | PR 3A / PR 4 で追加予定 | PR 3A / 4 ゲート対象 |

---

## 7. 実行証拠サマリおよび PR Lens 指摘監査

### 7.1 検証区分ごとの実測証拠

| 検証区分 | 実行スイート / 環境 | 結果 | 備考 |
| --- | --- | --- | --- |
| **`VERIFIED (REAL RUNTIME)`** | `AGY_TEST_FULL_RUNTIME_DIR=/tmp/agy-doc-runtime PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome npx vitest run server/tests/builtin-artifact-mcp.test.ts` | **13 passed / 0 skipped / 0 failed** | Mermaid SVG・`mermaid.parse()` 行エラー・CSV 表 PNG＋領域指定・Markdown PDF/DOCX・PDF 差分検証・任意スライド PPTX 検証に加え、**`sandboxMode: 'strict'` / `allowUnsandboxedDocWorkers: false` による実 `bwrap` サンドボックス内での Python・LibreOffice・pandoc・qpdf 実行**まで合格（`bwrap` で `/etc/libreoffice` 未マウントにより LibreOffice が `NoSuchElementException` で異常終了する実バグを検出し `sandbox-worker.ts` で修正済み）。 |
| **`VERIFIED (REAL RUNTIME)`** | `AGY_TEST_SMARTART_FILE=/tmp/smartart-simple.pptx /tmp/agy-doc-runtime/venv/bin/python3 -m unittest server.tests.artifact_doc_worker_test -v` | **34 / 34 passed** | 実 PowerPoint `smartart-simple.pptx`（`venn1`）・`cycle4`・`pyramid1`・`matrix_snake`・`hierarchy1`・`process1` の SmartArt ノード増減＋再編集＋`chMax=7` 超過拒否（終了コード 4）、任意スライド PPTX 視覚整合＋リソース予算 4 状態、XLSX/DOCX `XML.iterparse` ストリーミング範囲読取を含む全 34 テスト合格。 |
| **`VERIFIED (REAL RUNTIME)`** | `npm run typecheck && npm run build && npm test`（`8122eeb` 時点の記録。`AGY_TEST_FULL_RUNTIME_DIR` 未設定の Base ChatUI モード） | **全 23 スイート合格（154 passed / Full Runtime 等 3 テストは明示的に `SKIPPED`）** | `adapter-verification.test.ts`（Code JSON/YAML/XML・SVG XML/viewBox/XSS/重なり・HTML 構文/相対参照/CSP の正常・異常テスト 9 件）および `architecture-conformance.test.ts`（0 違反）を含む全 23 スイート合格。`it.skipIf(...)` により、未実行の Full Runtime / strict `bwrap` テストが誤って `passed` として計上されないことを保証。 |
| **`VERIFIED (REAL RUNTIME)`** | 修正後の型チェック・ビルド、`adapter-verification.test.ts`、`artifact-capabilities.test.ts`、`layout-mode-and-sandbox.test.ts`、`architecture-conformance.test.ts` | **77 / 77 passed** | 既存 HTML ビューアを Chromium 156 で実行。構文の正常・異常、SVG の変換と除外、CSP と依存の区別、検証予算を確認。 |
| **`VERIFIED (REAL RUNTIME)`** | 修正後の `server.tests.artifact_doc_worker_test` | **34 / 34 passed** | ポータブル LibreOffice 26.2.7 と PowerPoint 生成の SmartArt フィクスチャを用いた Python ワーカーの実ファイル検証。 |
| **`FAILED`（履歴・後続修正済み） / `UNVERIFIED`（旧環境）** | 旧環境での Full Runtime MCP の PPTX 視覚検証、strict `bwrap` | **PPTX テスト 1 件 `FAILED`（履歴・修正済み）、strict `bwrap` 1 件 `UNVERIFIED`（スキップ）** | ワーカーの固定 PATH に LibreOffice がなく PPTX 視覚検証が `scope: none` で失敗（次行の修正版で `VERIFIED (REAL RUNTIME)` へ解消済み）。入れ子実行環境の `bwrap` は UID マップ設定で起動できず未実行（`UNVERIFIED`）。失敗と未実行を分離記録。 |
| **`VERIFIED (REAL RUNTIME)`** | `AGY_TEST_FULL_RUNTIME_DIR=/tmp/agy-pr2-strict-runtime AGY_REQUIRE_STRICT_ARTIFACT_RUNTIME=1 npm --workspace=server run test -- tests/builtin-artifact-mcp.test.ts -t 'Full Runtime\|strict bwrap'` | **3 / 3 passed** | Python 3.13、LibreOffice 26.2.7、qpdf 12.2、Pandoc、Chromium を read-only 配備。strict bwrap を必須にして、PPTX 対象スライドの SSIM、PDF、Markdown、Mermaid、および HTML/SVG のブラウザ検証を確認。 |
| **`VERIFIED (MOCK / EMULATION)`** | `acp-transparency.test.ts`, `builtin-artifact-mcp.test.ts`（ACP ターン帰属・`session/load`・`session/resume` 経路） | **passed** | `agyMode: 'mock'` の拡張モック ACP クライアントによる検証。 |
| **`UNVERIFIED`** | 実 `agy` バイナリ / 実 Microsoft PowerPoint・Word・Excel デスクトップアプリ / 物理 iPhone（iOS Safari・PWA） | **未検証（環境非搭載）** | LibreOffice やモック検証をもって検証済みと混同しない。実 `agy` 検証は `AGY_REAL_TEST=1 node scripts/verify-real-agy-artifact-mcp.mjs` を実機環境で実行すること。 |

### 7.2 PR #37 PR Lens 過去指摘の再照合結果

PR #37 に過去に記録された全 6 件の PR Lens 指摘について最新コードと再照合した：
- `#4688390115`（`edit_presentation` の `text is None` ガード）: 修正済み確認（`c771621` 以降継続維持）。
- `#4688390123`（`readActiveArtifactBytes` の 100MB 制限適用範囲）: 修正済み確認（`c771621` 以降継続維持、さらに `readRange` をストリーミング/部分読取化）。
- `#4688441346`（`deploy/setup-doc-runtime.sh` の RAM プローブ失敗時フォールバック）: 修正済み確認（`80446ff` 以降継続維持）。
- `#4688517338`（`artifact-service.ts` `readRange` における `this.documentWorker.available` 事前チェック欠落）: **本修正で解消**（`artifact-service.ts` に `this.documentWorker.available &&` ガードを追加し、`builtin-artifact-mcp.test.ts` で Base ChatUI 時の 422 `UNSUPPORTED_OPERATION` 返却をテスト化）。
- `#4689345173`（`MarkdownAdapter.verify` の `decodeURIComponent` 例外保護）: 修正済み確認（`bc6f405` 以降継続維持）。
- `#4689533352`（`MarkdownAdapter` `sanitizeHref` の二重 HTML エスケープ防止）: 修正済み確認（`88fe84e` 以降 `unescapeBasicHtmlEntities` により継続維持）。


## 8. PR #38 の操作単位検証

対象は添付設計書第10章の PR 3A。固定ベースは PR #37 HEAD `5c49b3a4914fd26073d66dc510e3f2acc0fb89f9`。各行は対象操作と証拠を対応付ける。最新のコミットと実行結果は [PR #38 の Checks](https://github.com/tomo8812/AGY-ChatUI/pull/38/checks) を参照する。

| 設計書 | 操作 | 検証証拠 |
|---|---|---|
| 4.2、FUNC-04、RICH-ARCH-06 | 追加ランタイムと外部ワーカーを無効にした構成で CSV/TSV の絞り込み・セル変更・行列追加、Markdown/Code の保存。ホストの既存 PPTX 閲覧で構造と座標から別々に編集依頼を作成。リッチ UI の状態変更・リセット | `e2e/base-chatui-viewer-and-targeting.spec.ts`。実 Fastify、実ファイル、認証済み API。PPTX のワーカー能力が無効、対象再解決が成功し領域 PNG が空であることを確認 |
| 4.3、7.1、FUNC-01、UX-07 | PPTX の選択、F2 でキャンバス内編集、リサイズ、書式、図形・表・画像・スライド構造の保存。表と画像を一つの下書きに積み、一版で保存 | `e2e/artifact-real-file-editing.spec.ts`。SVG 基本図形、透明スプライト、グループ内の回転・透明度・影、画像、表、背景を含む実スライド。ブラウザーキャプチャと LibreOffice 出力を SSIM 0.95 以上、MAE 5 以下で比較 |
| 4.3、7.1、FUNC-03、FUNC-04 | 仮想グリッドのキーボード移動、セル番地への移動、全体検索、セル編集、表示外・別シート参照の未保存数式、CSV/TSV の全行フィルタ | `e2e/artifact-real-file-editing.spec.ts` の `A1+Z900+Other!B50`、`e2e/base-chatui-viewer-and-targeting.spec.ts` のフィルタ越しの元行編集と複数構造操作。参照取得は Revision 固定で、外部ブック・許可外関数・循環参照を評価しない |
| 4.3、7.1、FUNC-02 | DOCX の見出し移動、書式、既存簡易表のセル保存、複数段落・表の追加順、保護要素の保持 | `e2e/artifact-real-file-editing.spec.ts` で元の混在書式、既存表のセル、追加ブロックと保存版を照合。画像は作成時にプレビューと幅調整が可能。埋め込み画像を含む複雑な段落は保護 |
| 4.2、4.3 | 文書編集時のサイズ制御 | Word の段落文字数・ラン数による UI 拒否および保存時の切り詰めを削除。画像の 6,000,000 バイトはワーカーと PPTX プレビュー API の Base64 8,000,000 文字から算出。個別画像の安全性と寸法の検証および編集リクエスト全体の上限を維持 |
| 5.1、5.2、PIN-04 | 先に保存して依頼、保存済み版へ依頼、既存下書きへの復帰。依頼一覧の修正、順序変更、削除。PDF のページ・本文・ピン・領域を指定 | `e2e/base-chatui-viewer-and-targeting.spec.ts` の版選択、`e2e/artifact-real-file-editing.spec.ts` の実際の依頼作成と再解決。PPTX/DOCX は選択した XML 要素のフィンガープリント、PDF はページ内容と領域座標のダイジェストを保持。PDF は元の不変版を照合し、版が変われば再確認にする |
| 6.2、RICH-02〜08、PERF-03/04 | 遅延読込、動的属性、各ノード種別の描画、10 グラフ種別、欠損・出典、状態連動、明示操作 | `e2e/rich-component-catalog.spec.ts` がノード描画と副作用の呼出し・確認取消を検証。`e2e/rich-inline-rendering.spec.ts` が画面外チャートの復帰と仮想表を検証。カタログのホストはテスト内で記録し、実チャット送信は実行しない |
| 7.1、第10章 | PC 1280×720、1440×900、1920×1080、iPhone 相当 WebKit 375×812、430×932。ライト/ダークのキャプチャ、キーボード操作、更新競合時の下書き・ズーム保持 | `e2e/artifact-real-file-editing.spec.ts`、`e2e/pr3a-prototype.spec.ts` と `pr3a-browser-captures`。`pr3a-evidence.json` が各画面の実操作、Revision、対象セレクター、PPTX 視覚値を記録 |

ブラウザー試験は Chromium と WebKit の CSS ビューポートで実行する。Office の実ブラウザー試験は CI の Compact テスト構成、Base 試験は追加ランタイムを無効にした構成を使用する。通常のチャット送信経路との統合、全形式と全 TargetSelector の統合は設計書第10章の PR 3B。物理 iPhone による最終監査は PR 4。

---

## 9. PR 3A 設計書との残存不一致是正・適合性検証記録

HEAD `807e4ff` 以降の設計書（4.3 節、5.2 節、6.2 節、7.1 節、PIN-02、FUNC-01、UX-01、UX-07、PERF-03/04）との残存不一致について、PR 3A スコープ内で以下の是正を実施・検証した。PR 3B / PR 4 担当範囲の前倒しは行わない。

### 9.1 是正項目と実装箇所

| 区分 | 対象設計要件 | 是正内容 | 主実装箇所 |
| --- | --- | --- | --- |
| **1. 対象指定の内容結合フィンガープリント** | 5.2 節・`PIN-02`（XLSX） | 全体 SHA-256 代用を廃止し、Pure-JS ストリーミング XML 解析でシート構造ハッシュ（`expectedSheetStructHash`）および対象範囲の値・数式・並び順を順序結合したハッシュ（`expectedRangeValuesHash`）を算出・照合。未設定・値変化・数式変化・行/列並び替え・構造変化を `needs_review` として検出。Base ChatUI（外部ワーカーなし）でも動作。 | `server/src/artifacts/adapters/ooxml-target.ts`, `server/src/artifacts/adapters/registry.ts`, `server/src/artifacts/artifact-service.ts`, `web/src/components/ArtifactWorkspace/modules/GridModule.tsx` |
| **1. 対象指定の内容結合フィンガープリント** | 5.2 節・`PIN-02`（CSV/TSV） | `csv_range` / `csv_row_col` に `expectedRowCount`・`expectedColCount`・`expectedHeaderHash`・`expectedRangeValuesHash` を必須化。`GridModule.tsx` から `targetHashes=true` で取得・付与し、`CsvAdapter.resolveTarget` で欠落および行列数・ヘッダー・範囲値・並び順変化をすべて `needs_review` 判定。 | `server/src/artifacts/adapters/csv-adapter.ts`, `server/src/artifacts/artifact-service.ts`, `web/src/components/ArtifactWorkspace/modules/GridModule.tsx` |
| **1. 対象指定の内容結合フィンガープリント** | 5.2 節・`PIN-02`（PDF） | 全体 SHA-256 依存を廃止し、Pure-JS PDF パーサー（xref / ObjStm / ページツリー / コンテンツストリーム / 回転 / 寸法 / リソース / 注釈）で実ページ単位の `expectedPageContentHash` および対象ページ結合の `expectedRegionDigest` を算出・再解決時に照合。他ページ編集では対象ページが `resolved` を維持し、対象ページ回転・寸法・内容変更・範囲逸脱を `needs_review` 検出。Base ChatUI でも外部ワーカー不要。 | `server/src/artifacts/adapters/pdf-target.ts`, `server/src/artifacts/adapters/registry.ts`, `server/src/artifacts/artifact-service.ts`, `web/src/components/ArtifactWorkspace/modules/PdfModule.tsx` |
| **1. 対象指定の内容結合フィンガープリント** | 5.2 節・`PIN-02`（DOCX） | `paraId` 非存在時の重複段落誤一致を防止するため、`contextBeforeHash`・`contextAfterHash`・`occurrenceIndex`・`duplicateCount` を算出し、`resolveTarget` で前後文脈および一意性を厳格検証。同一内容の重複段落が Revision 変更で位置移動した場合は `needs_review`（`ambiguous_duplicate_paragraph`）とし別段落を誤解決しない。 | `server/src/artifacts/adapters/ooxml-target.ts`, `server/src/artifacts/adapters/registry.ts`, `web/src/components/ArtifactWorkspace/modules/DocxModule.tsx` |
| **2. Base ChatUI・非 localhost HTTP 互換性** | Base 互換性 | `PdfModule.tsx`・`PdfCanvasCore.tsx` から `crypto.subtle.digest` 直接呼出しを全面撤去し、Pure-TS FIPS 180-4 SHA-256 実装（`sha256Hex`）へ統一。`window.crypto.subtle === undefined` の非 localhost HTTP 環境でも PDF ページ・ピン・領域の対象指定が完走。 | `web/src/utils/sha256.ts`, `web/src/components/ArtifactWorkspace/modules/PdfModule.tsx`, `web/src/components/shared-ui/document/PdfCanvasCore.tsx` |
| **3. PPTX 視覚整合性（bbox・領域単位・0 ゴースト）** | 4.3 節・`FUNC-01`・`UX-07` | 全体 SSIM のみでの局所破綻見落としを防止するため、Pure-Node PNG デコーダー＋領域別 SSIM/MAE 監査ヘルパー（`auditRegions`）と Python ワーカーの図形 bbox 単位検証を追加。`PptxModule.tsx` で削除済み図形（`removedShapeIds`）をレイヤー・ヒット領域・選択状態・リサイズハンドルから完全除外し、移動・削除後の残像 0 件を保証。 | `e2e/helpers/visualAudit.ts`, `server/scripts/artifact_doc_worker.py`, `web/src/components/ArtifactWorkspace/modules/PptxModule.tsx`, `e2e/artifact-real-file-editing.spec.ts` |
| **4. 基本編集 UI の設計適合性** | 4.3 節・7.1 節・`UX-01` | (a) `SourceEditor.tsx` にビューポート限定 `highlight.js` CodeMirror `ViewPlugin` を追加し、Python・JSON・YAML・XML・HTML・CSS・SQL・Bash・Rust・Go・Java・C/C++ 等の主要言語でライト/ダーク双方の構文強調を維持。(b) `DocxModule.tsx` の 40 ブロック単位ページ切替を廃止し、`CHUNK_SIZE=60`＋`IntersectionObserver` 遅延チャンク読込・見出し直接ジャンプ対応の連続文書キャンバスへ刷新。(c) `PptxModule.tsx` のサムネイル前後 4 枚制限を撤廃し、全スライド対応スクロール一覧＋遅延サムネイル＋スライド番号直接移動 UI を実装。 | `web/src/components/shared-ui/editor/SourceEditor.tsx`, `web/src/components/ArtifactWorkspace/modules/DocxModule.tsx`, `web/src/components/ArtifactWorkspace/modules/PptxModule.tsx`, `web/src/components/ArtifactWorkspace/workspace.css` |
| **5. リッチ UI の安全制限と性能** | 6.2 節・`PERF-03`・`PERF-04` | (a) `BlockRenderAccounting` によりブロック全体で累積展開ノード数（≤ 2,000）・総 SVG 要素数（≤ 2,000）・データ点数（≤ 10,000）・AST 評価ステップ（≤ 20,000）を兄弟ノード・動的 `repeat`・部分再描画・遅延読込（`SvgScene` / `RichChart` / `NodeEdgeDiagram`）横断で厳格保証。(b) `compileRichDynamicPlan` / `evaluateRichDynamicState` により AST キャッシュ・`computed` 依存グラフ差分再計算・未変更サブツリーメモ化を導入し、連続スライダー操作時の文書全体シリアライズ・再検証・不要再描画を排除。 | `server/src/rich/rich-validator.ts`, `web/src/components/shared-ui/RichExprEvaluator.ts`, `web/src/components/shared-ui/RichStateStore.ts`, `web/src/components/shared-ui/runtime.ts`, `web/src/components/shared-ui/RichRenderer.tsx`, `web/src/components/shared-ui/RichChartRenderer.tsx`, `web/src/components/shared-ui/NodeEdgeDiagram.tsx` |
| **6. PR Lens 指摘（検索中の版・シート変更検知）** | 整合性・競合安全 | `GridModule.tsx` の `nextMatch` に検索開始時の `revisionKey`・`sheetId`・`selectedRange` 保持および非同期完了時の再検証ガードと `AbortController` を適用し、検索中に版更新・シート切替が発生した際の陳腐化結果適用を防止。 | `web/src/components/ArtifactWorkspace/modules/GridModule.tsx` |

### 9.2 検証区分ごとの実測証拠（PR 3A 是正後）

| 検証区分 | 実行コマンド / スイート | 結果 | 確認内容 |
| --- | --- | --- | --- |
| **`VERIFIED (REAL RUNTIME)`** | `npm run typecheck && npm run build` | **0 errors**（`web` 本番ビルド＋`production-boundary` 検査＋`server` TypeScript ビルド） | 型安全性およびテストフィクスチャ本番混入ゼロ（`NEG-11`）を確認。 |
| **`VERIFIED (REAL RUNTIME)`** | `npm --workspace=server run test -- tests/target-identity-and-bundle-isolation.test.ts` | **8 / 8 passed** | XLSX/CSV/PDF/DOCX PIN-02 契約・Pure-TS SHA-256 既知ベクター・PPTX `auditRegions`（全体 SSIM ≥ 0.96 でも局所破綻 bbox を fail 検出）・`BlockRenderAccounting` ブロック横断上限・`RichStateStore` 連続 100 回スライダー更新（非依存購読通知 0 回・依存 `computed` のみ再計算・サブツリー再利用確認）。 |
| **`VERIFIED (REAL RUNTIME)`** | `npm --workspace=server run test -- tests/frontend-architecture-conformance.test.ts tests/architecture-conformance.test.ts tests/rich-state-store.test.ts tests/rich-security-negative.test.ts tests/rich-explicit-actions.test.ts tests/concurrency-and-sync.test.ts tests/viewer-cache.test.ts tests/web-user-sequence.test.ts tests/artifact-capabilities.test.ts tests/artifact-revision-reads.test.ts tests/artifact-structure-edits.test.ts tests/files-and-projects.test.ts tests/auth-and-rbac.test.ts tests/builtin-artifact-mcp.test.ts` | **全スイート合格**（Full Runtime 依存 4 テストのみ `SKIPPED`） | 既存サーバー・アーキテクチャ・認証・同期・Rich セキュリティ・内蔵 MCP（Base）に回帰なし。 |
| **`VERIFIED (REAL RUNTIME)`** | `e2e/viewer-syntax-and-target-hashing.spec.ts` Test 1（実 Fastify Base ChatUI サーバー＋実 Chromium、`window.crypto.subtle = undefined`） | **1 / 1 passed** | 非 localhost HTTP 相当環境で PDF `pdf_region`（`expectedPageContentHash` ≠ 全体 SHA-256・`expectedRegionDigest`）および CSV `csv_range`（`expectedRowCount`・`expectedColCount`・`expectedHeaderHash`・`expectedRangeValuesHash`）の UI 依頼作成とサーバー再解決 `resolved` を実ブラウザで実証。 |
| **`VERIFIED (MOCK / EMULATION)`** | `PLAYWRIGHT_EXECUTABLE_PATH=... npx playwright test --project=pc-chromium e2e/viewer-syntax-and-target-hashing.spec.ts e2e/pr3a-prototype.spec.ts e2e/rich-inline-rendering.spec.ts e2e/rich-component-catalog.spec.ts` | **13 passed / 0 failed**（`iphone-webkit` 専用 4 件のみ環境未導入により `skipped`） | `viewer-syntax-and-target-hashing.spec.ts` で 5 解像度（`1280×720`, `1440×900`, `1920×1080`, `375×812`, `430×932`）の `SourceEditor` Python hljs・`DocxModule` 130 ブロック連続キャンバス＆見出しジャンプ・`PptxModule` 15 スライド全一覧＆番号ジャンプ＆図形削除後 0 ゴースト（SVG・リサイズハンドル・bbox 差分）・`RichRenderer` 連続スライダー操作時非依存 DOM 変更 0 件を実 Chromium とスクリーンショット目視で確認。 |
| **`UNVERIFIED`** | Full / Compact Runtime（LibreOffice + Python doc-runtime による `e2e/artifact-real-file-editing.spec.ts`・`artifact_doc_worker_test.py`）、WebKit エンジン（`--project=iphone-webkit`）・物理 iPhone（iOS Safari / PWA）、実 `agy` バイナリ、Microsoft Office デスクトップ、GitHub PR Lens CI | **未検証（本 Linux コンテナ非搭載）** | 本環境には LibreOffice / Python doc-runtime venv / Playwright WebKit / `agy` / `gh` が未導入のため未実行。CI（Compact/Full ランタイム＋WebKit）および実機環境での実行結果をもって最終確定すること。 |


## 10. PR #38 の対象同一性・大規模文書・操作幅（履歴記録）

> **履歴注記**: 本節および §11〜§12 に記載された旧上限値（例: 展開後 2,000 ノード・20,000 AST ステップ・OOXML 200 MiB・29 種セレクター）は改訂前フェーズの履歴記録であり、現行仕様（展開後 10,000 ノード・100,000 AST ステップ・512 MiB・24 対象指定方式・21 ツール）は **§18・§19** を正とする。

起点は `733a78c284caea0d670a848be593ff59478ee5ab`。この修正の判定は、[PR #38 の Checks](https://github.com/tomo8812/AGY-ChatUI/pull/38/checks) でコミット SHA が最新 HEAD と一致する実行を参照する。

| 設計要件 | 実装と回帰検証 |
| --- | --- |
| 5.2・PIN-02 | Markdown／コードの行・文字範囲は必須の SHA-256 と前後文脈、出現順を検証する。同じ文脈で一致する候補が複数ある場合は `needs_review` とする。DOCX は一意の段落 ID または内容と文脈の一意一致が必要。PPTX はスライドの構造と、レイアウト・マスター・テーマ・画像・グラフ・埋め込みパートなどの依存関係を照合する。PDF と PPTX の旧フィンガープリントは、新方式との照合時に再確認が必要になる。 |
| 4.2・PERF-01 | OOXML の展開安全予算は 2,000 エントリ、200 MiB、圧縮比 100 倍。XLSX の広範囲は SAX で実セルだけを順序付きでハッシュ化する。旧形式の範囲ハッシュも照合できる。PDF はページツリーを反復走査して全枝の件数と循環を確認し、選択ページだけの本文・資源・注釈を処理する。本文選択はページ内オフセット、文脈、PDF.js の位置を含むセレクターとして保存する。展開は対象処理全体の 200 MiB 予算内で行う。 |
| 5.2・PERF-01／06 | 対象照合は ACP や外部レンダラーと独立した専用 Node.js プロセスで実行する。処理を 1 並列に保ち、材料となる版とディスク内容を照合する。行範囲の出現照合は線形のパターン照合を使い、抜粋の表示上限を超える範囲も全文をハッシュ化する。DOCX は表示付近とアクティブな選択を描画し、計測済みの高さと容量制限付きキャッシュでスクロールと下書きを維持する。 |
| 7.1・UX-01／02 | ソース編集、Word 書式、表移動の補助操作は表示幅に応じて開閉式のコマンドメニューへ移す。DOCX の見出しジャンプ、描画範囲外のアンマウントと復帰、表検索の途中でのシート切替をブラウザーで検証する。 |

ブラウザー検証は実ドキュメント処理とビューポートエミュレーションを併用する。CI の `pr3a-browser-captures` は Compact／Full の結果をディレクトリ別に保存し、`pr3a-evidence.json` にプロファイル、解像度、操作、Revision、PPTX の bbox 領域別 MAE／SSIM、移動・削除後の比較を記録する。露出したレイアウト背景とマスターヘッダーの画素は背景の基準で、下段の SVG 図形は図形の基準で照合する。対象は Chromium 1280×720・1440×900・1920×1080 と WebKit 375×812・430×932。ブラウザーハーネスの Office 操作は開発／CI 用の明示的な非隔離構成で実行する。物理 iPhone と実 `agy` の確認は §11.2 の環境区分に従う。


## 11. PR #38 の設計契約修正

確認起点は PR #38 の `95747dee77a5cb22485f621b92f0f632f43d13cb`。実行結果は下記の検証区分と対象コミットの Checks を参照。

| 要件・指摘 | 実装と検証経路 |
| --- | --- |
| PIN-02 · A-01、A-02 | PDF のページハッシュは Catalog の Optional Content とフォーム、ページの描画グループ、継承リソース、ページの内容・注釈を結合する。DOCX は段落の参照 ID、関係の種類と参照先、埋め込みパートとその依存を結合する。外部リンクはパッケージに記録された宛先を照合する。関係未解決時は対象を確定できない。回帰テストは `target-identity-and-bundle-isolation.test.ts`。 |
| PIN-02 · A-03 | XLSX・CSV・TSV の再解決は保存した元 Revision と現版の選択範囲、および行・列の文脈を照合する。対象行・列に同一候補が複数存在する場合は再確認が必要。元版を取得できない場合も対象を確定できない。実 Revision の回帰テストは `artifact-commit-recovery-regressions.test.ts` と `target-identity-and-bundle-isolation.test.ts`。 |
| PIN-02、PIN-05、MCP-15 · A-04、A-05、V-01 | `target-resolver.ts` は系列候補の一意性、評価値、出典の実体、親スロットと所属タブを照合する。 `edit_request_get` は `untrustedTargetContent` に依頼時の状態・テーマ・抜粋と現在の抜粋を収録する。 `userInstruction` と再解決状態は別フィールド。保存時の照合後も、依頼完了はユーザーが確認する。HTTP MCP の回帰テストは `edit-request-lifecycle.test.ts`。 |
| RICH-02、RICH-03、RICH-05〜08、SEC-08、NEG-07 · B-01、B-02、C-01〜04 | `rich-node-contract.ts` と `rich-validator.ts` をサーバーとブラウザで使用する。リテラルと評価後の型、出典・系列・タブ・SVG の ID、図解の接続、保存アクションの種類を検証する。二軸の積み上げ棒は軸ごとに描画枠を確保し、欠損と出典をページ送りで表示する。図解はラベルを折り返し、全項目も閲覧できる。コード下書きは言語を指定して共通エディターを遅延読み込みする。 |
| FUNC-01、UX-07、PIN-01 · D-02 | `PptxModule.tsx` は Base の変換 PDF 経路と、Compact/Full のキャンバス経路の双方で共通選択基盤（`shared-ui/pin/`）を用い、スライド全体・ピン・矩形領域（`pptx_region` / `expectedSlideHash`）・構造要素を提供する。キャンバスでは回転・反転した境界、透過スプライトの描画境界、グループの子座標変換を使用する。編集後の LibreOffice との画素一致は `artifact-real-file-editing.spec.ts` の対象。 |
| FUNC-05、PIN-02 · D-01、V-03 | PDF の AI 編集依頼用対象指定は `pdf_page`・`pdf_pin`・`pdf_region` に統一し、通常の文字選択・全文検索・コピーおよび MCP の注釈・頁操作・検証機能を維持する。実 PDF の目次・内部リンク・フォーム・添付・注釈・メタデータ・Optional Content と描画比較は `artifact_doc_worker_test.py`。 |
| FUNC-10、PIN-01 · D-03 | `SourceEditor.tsx` から 1-based UTF-16 の排他的終端で文字範囲を指定できる。CRLF はハッシュ計算時に正規化。サロゲートペアを分割する境界は拒否する。複数行の範囲と抜粋・文脈の照合は `artifact-commit-recovery-regressions.test.ts`。 |
| FUNC-03 · D-04 | `GridModule.tsx` は元セルの型を尊重し、数値入力の文字列を `valueType: "number"` でワーカーに渡す。 `artifact_doc_worker.py` は Excel の有効桁数を超える数値と JSON の安全整数範囲を超える裸の数値を編集前に拒否する。元の文字列、先頭ゼロ、空文字、真偽値、数式の区分を維持する。対象指定は共通選択基盤（`GridTargetControl`）経由で XLSX（`xlsx_range` / `xlsx_row_col` / `xlsx_sheet`）と CSV/TSV（`csv_range` / `csv_row_col`）を提供する。 |
| MCP-12、MCP-02 · E-01、E-02 | 単一復元は現在版と参照版の依存パスの和集合を比較する。UI・REST・MCP・`artifact_capabilities`・`rich_capabilities` は単一の選択方式レジストリ（`shared/target-selection-registry.ts`）を参照し、§5.2 確定の 29 種セレクターのみを公開・受理する。廃止方式は新規受理を拒否し、保存済み依頼は履歴を保持して再指定を促す。 |
| PERF-01、SEC-05 · V-02 | 専用解析プロセスは対象指定専用の 32 MiB 入力上限・固定 640 MiB RSS 上限を撤廃し、`ResourceGovernor`（`computeTargetInspectionBudget`）でホストの利用可能メモリと入力規模に応じた動的 RSS・V8 ヒープ・タイムアウト（30 秒 / 大規模 60 秒）を割り当てる。OOXML の 200 MiB 展開上限・Zip Bomb 対策・出力 4 MiB 安全上限は維持する。RAM 12GB 環境で 32 MiB 超の正常ファイル解析が成立し、低メモリ時は `503 RESOURCE_BUSY` で通常チャット・ACP・既存閲覧を保護する。 |

## 12. 改訂設計書（§4.2 / §5.2 / §7.1 / 第 10 章 / 第 11 章）適合改修

- **共通選択基盤・単一レジストリ契約（PIN-01）**: `shared/target-selection-registry.ts`（`TARGET_SELECTOR_REGISTRY` / `getRegisteredUiModesForFormat` / `extractSupportedSelectorKinds` / `getTargetInspectionChannelForRequest` / `buildTargetInspectionRequestParams`）を選択方式・UI モード・対応ビュー・対象情報取得チャネル・再解決処理の唯一の情報源とし、`server/src/artifacts/adapters/registry.ts`（`DOCUMENT_TARGET_RESOLVERS` / `getRegisteredTargetBinding`）と `server/src/artifacts/artifact-service.ts`、`web/src/components/shared-ui/pin/`（`useRegisteredPinModes.inspectTarget` 等）を登録契約へ統合。UI 側の独立定義・許可リスト（`PDF_PIN_OPTIONS`, `PPTX_PIN_OPTIONS`, `allowSheet`, `allowCharRange`, ハードコード `canPin`）を撤去し、レジストリおよび `artifact_capabilities` の変更が UI・REST・MCP・能力 API へ一貫反映される構成とした。
- **PR3A 対象形式の適合**: PPTX（全体・ピン・矩形 `pptx_region`［`expectedSlideHash`］・構造要素を Base/Compact/Full で整合）、XLSX（セル範囲・行列・シート）、CSV/TSV（セル範囲・行列ともにストリーミング `hashOnly` で対象同一性ハッシュと上限付き抜粋を分離し、512 KiB レスポンス上限によるセル範囲選択不可を解消）、PDF（ページ・ピン・矩形に統一しつつ通常文字選択/検索/コピーおよび MCP 注釈操作を維持）、DOCX（段落指定を PPTX と同一の共通 `ElementTargetControl` + `PinModeToolbar` へ接続し、既存の段落クリック・スクロール・閲覧・直接編集 UX を維持）、Markdown（ソース行範囲）、コード（行・文字範囲：`code_char_range` の「対象へ移動」で `selectCharRange` により開始列・終了列まで正確に再表示）、軽量リッチ回答（5 種・`rich_svg_element` 撤去）を共通基盤へ統合。共通空間選択部品（`SpatialPinOverlay.tsx`）では外部の確定対象強調（`highlightedArea`）変更時に一時選択状態を自動クリアし、同一ページ・同一スライド内の別対象への移動時も移動先を正確に強調表示する。
- **廃止方式の撤去**: §5.2 表外の 30 種セレクター（`pdf_text_range`, `pdf_annotation`, `video_frame_region`, `image_freeform`, `svg_element`, `html_dom_element`, `html_text_range`, `html_viewport_region`, `md_heading`, `md_block`, `md_code_block`, `md_table`, `code_symbol`, `mermaid_node`, `mermaid_edge`, `mermaid_group`, `rich_svg_element` および Office 細分化セレクター）をスキーマ・アダプター・能力 API から撤去し、登録外セレクターは一括拒否する。
- **共通エラー処理（§4.2 / §5.2 / PERF-01）**: 共通シェル（`WorkspaceShell.tsx`）に `WorkspaceErrorBoundary` を集約し、PR3A 全対象形式（PPTX・PDF・DOCX・XLSX・CSV/TSV・Markdown・Code）でプレビュー不可時は `PreviewUnavailableFallback`（ダウンロード導線＋判明時のみの簡潔な理由＋再試行）、対象解析のみの失敗時はプレビューを維持したまま `TargetInspectionErrorBanner`（再試行・再選択・閉じる）へ統一。DOCX の対象解析エラーと画像エラーを分離し、破損・暗号化・容量超過等に対する形式別の特殊表示を撤去。
- **検証区分**: 実ファイル・SQLite・実 HTTP MCP・実ビルド・33 MiB 超ファイル対象解析・レジストリ単一情報源整合（UI モード導出・能力フィルタ連動）・廃止方式拒否/履歴保持・`pptx_region`・アーキテクチャ適合性検査は `VERIFIED (REAL RUNTIME)`。Playwright 実ブラウザ E2E（本環境は Playwright ブラウザ未導入）・実 `agy acp`・物理 iPhone・実機低 RAM 負荷試験は `UNVERIFIED (REQUIRES PLAYWRIGHT BROWSER / REAL AGY / PHYSICAL IPHONE)`。

## 13. PR #38 設計適合性監査 統合修正（A01〜A10・B01・C01〜C05）

- **PR1 共通基盤・永続化・依存管理（A01〜A10）**:
  - **A01（履歴 GC）**: `commitFileMutation`・`ingestWorkspaceFile`・`recordExternalSyncOnRecovery`・`dep-propagation` のリース解放後に `PerUserBlobManager.runGcForUser` を接続。未参照ブロブの先行回収、重複排除済み物理ブロブの実解放量に基づく保持上限適用、非完了/`ambiguous_quarantined` ジャーナル `new_deps_json` 依存ブロブの保護を実装。
  - **A02（相対依存抽出）**: `dependency-manifest.ts` で HTML の非引用 `src`/`href`/`poster`/`srcset`、Markdown 参照形式画像（フル・省略・ショートカット）、CSS `@import url(...)` を対応し、CSS 登録状態と最小探索深さ（`exploredCssMinDepth`）＋循環ガード（`activeCssStack`）を分離。
  - **A03〜A05（外部同期・依存伝播・プロジェクト同期・編集依頼再検証）**: `syncWorkspaceChangesAsArtifacts` で開始時存在・終了時消失パスを検出し `ArtifactService.syncExternalDeletionIfTracked` へ接続。`recordExternalSyncOnRecovery`・`recordExternalDeletion` で同一トランザクション内に永続伝播キュー登録と `syncProjectMetadataInTx` を統合し、編集競合で拒否された場合も確定済み `external_sync` の伝播を `finally` で実行。`dep-propagation.ts` へ `syncProjectMetadataInTx`・`onArtifactUpdated`・`runGcForUser` を接続し、`dependency_sync` 後に `project_files`/`context_version`/`project.updated` の同期および `applied_unverified` 編集依頼の `needs_review` 再検証を実行。
  - **A06（一括復元）**: `batch-restore.ts` および `ArtifactService.restoreDependencyBlobLocked` で対象過去 Revision の依存マニフェスト `blob_sha256` を直接根拠とし、未登録・削除済み・個別履歴欠落の依存ファイルも統一保存経路で復元（未登録の現存依存ファイルは `ingestExistingDiskFileLocked` 共通登録契約へ統合し、後続が No-Op の場合も依存マニフェスト・`project_files`/`context_version`・Outbox 通知を成立。ブロブ欠損時は `422 REVISION_SNAPSHOT_UNAVAILABLE` で明示失敗）。
  - **A07（単一復元冪等性）**: `ArtifactService.restoreRevision` で `(artifactId, targetRevision, actor)` 由来の固定指紋を生成し、過去ブロブ読取・依存差分計算の前に `IdempotencyFlightCoordinator.execute` を実行。Stage T6 の `finalization_json` へ `dependencyDiff` を永続化し、GC 後・版進行後の再送でも確定応答を正しく再返却。
  - **A08（ファイルリンク安定読取）**: `link-resolver.ts` と `ingestWorkspaceFile` を単一 FD の `readContainedRegularFileNoFollowStable` へ統一し、`/api/chats/:chatId/resolve-link` で `409 EXTERNAL_CONCURRENT_WRITE` を 404 へ変換せず透過返却。
  - **A09〜A10（旧 URL・HTML サンドボックス・PPTX 変換整合・隔離契約）**: 旧未固定 `/api/files/:id/content`・`/sandbox` で外部ディスク変更を `syncExternalIfChangedForLegacyRead` で確定 Revision へ同期したうえで不変スナップショットから配信し、`ETag`・`X-Artifact-Revision`・`Content-Location`・`If-Range`・Range・PPTX→PDF キャッシュキーを完全一致化。`/sandbox?rev=<rev>` および `buildArtifactSandboxUrl` の Revision 固定を追加。`RenderCacheManager` へ `DocWorkerSandbox` を接続し、`bwrap` 利用可能時は隔離ワーカーで PPTX→PDF 変換を実行、`auto`/`off` の非 `bwrap` 環境では既存の読み取り専用ホスト LibreOffice 互換を維持。
- **PR2 描画キャッシュ（B01）**: `ArtifactService.renderPng` を `RenderCacheManager.getOrRender`（Single-Flight・原子公開・LRU・`fontConfigHash`/`engineVersion`/`renderOptions` キー・`rethrowErrors: true`）へ統合。
- **PR3A UI・対象指定（C01〜C05）**:
  - **C01**: `PdfModule.tsx` から `inspectTarget` 失敗時の例外握り潰しとクライアント側ハッシュ/ダイジェスト捏造フォールバックを撤去し、プロトタイプモック（`e2e/pr3a-prototype.spec.ts`）を正式メタデータ契約へ適合。
  - **C02**: `WorkspaceShell.tsx` で新規対象選択時に旧 `jumpTarget` を解除し、`useTargetSelection.ts`（`resolveRegisteredModeForJump`）で移動先セレクターに対応する登録済み選択モードへ自動切替。`PdfCanvasCore.tsx` の非選択モード時強調表示と `GridModule.tsx` の `xlsx_sheet` シート全体範囲復元を修正。
  - **C03**: `PdfCanvasCore.tsx` に `downloadUrl` を分離追加し、`PptxModule.tsx`・`DocxModule.tsx`・`PdfModule.tsx`・`ArtifactViewerModal.tsx` から原本ダウンロード URL を接続。
  - **C04**: `UnifiedViewerZoomShell.tsx` に `contentKey` を追加し、`DocxModule.tsx` HTML フォールバックで同一 Artifact の Revision 更新時に倍率とスクロール位置を維持（必要時のみ範囲クランプ）。
  - **C05**: `DocxModule.tsx` 後続チャンク取得の `.catch(()=>{})` を撤去し、Revision スコープのチャンクエラー状態と `TargetInspectionErrorBanner` による再試行導線を接続。
- **検証区分**: `npm run typecheck`、`npm run build`、`server/tests/artifact-workspace-contracts.test.ts`（16/16）、`streamed-file-links.test.ts`、`files-and-projects.test.ts`、`artifact-core-durability.test.ts`、`artifact-commit-recovery-regressions.test.ts`、`target-identity-and-bundle-isolation.test.ts`、`frontend-architecture-conformance.test.ts` 等サーバー Vitest スイートは `VERIFIED (REAL RUNTIME)`。Playwright 実ブラウザ E2E（本環境は Playwright ブラウザ未導入）・実 `agy acp`・物理 iPhone は `UNVERIFIED (REQUIRES PLAYWRIGHT BROWSER / REAL AGY / PHYSICAL IPHONE)`。

## 14. PR #38 第2回統合設計不一致修正（A01〜A02・B01〜B02・C01〜C05）

- **PR1 基盤・依存管理（A01〜A02）**:
  - **A01（HTML・Markdown 相対依存の構文解析）**: `server/src/artifacts/dependency-manifest.ts` を `parse5`（HTML/SVG の実タグ・実属性解析、`data-src`/`data-href` 等別属性を除外）および `mdast-util-from-markdown` + `mdast-util-gfm`（Markdown インライン画像・バランスの取れた括弧 URL・参照形式画像定義の AST 解決）へ移行。引用・非引用属性、CSS 再帰深さ・循環ガード、依存マニフェスト・伝播・一括復元（`restoreBundle`）の整合を検証。
  - **A02（プロジェクト資料の不変ブロブ配信統合）**: `server/src/routes/file-routes.ts` の `servePinnedRevisionContent` を共通エクスポート化し、`server/src/routes/project-routes.ts` の `GET /api/projects/:projectId/files/:fileId/content` から `project_file` に対応する project スコープ Artifact を解決、`syncExternalIfChangedForLegacyRead` による外部変更同期後に確定 Revision の不変ブロブを配信。`ETag`・`Content-Length`・`X-Artifact-Revision`・`X-Artifact-Sha256`・`Content-Location` を同一スナップショットに統一しつつ、既存 URL・所有者認可・添付ダウンロード・304 キャッシュ互換を維持。
- **PR2 MCP・制作契約（B01〜B02）**:
  - **B01（MCP `artifact_create` 形式別 create 能力強制）**: `ArtifactService.createArtifact` に `enforceCreateCapability` オプションを追加し、`builtin-artifact-mcp.ts` の `artifact_create` から有効化。直接 `content` の有無にかかわらず `registry.buildCapabilitiesResponse` の `create` 能力を適用し、`binary`/`media` を `unsupported_by_format` として拒否。ユーザーアップロードや内部取り込み等の汎用バイト列保存は制限しない。
  - **B02（`rich_save_as_artifact` 形式整合契約）**: `RichContentService.saveBlockAsArtifact`（REST・MCP 共通）で明示 `content` 受け取りを維持しつつ、`content` 省略時は自動変換可能な `json`（ドキュメント JSON）・`md`（Markdown）のみを生成し、自動変換未提供形式（`csv`/`svg`/`txt`/`code`）は `400 CONTENT_REQUIRED` で拒否して Markdown 暗黙保存を廃止。
- **PR3A 共通 UI・軽量リッチ UI（C01〜C05）**:
  - **C01（状態更新時の描画会計世代整合・画面外停止退避・`repeat` 入替重複解消）**: `RichStateStore.subscribeBeforeNotify` で React 再描画前に変更プロジェクションキーを通知し、`BlockRenderAccounting.invalidateKeys` が影響を受けるライブスコープの旧世代寄与を一括クリアしつつ、画面外停止中（`paused`）の変更済みスコープには `stale` を付与。ライブ更新が上限を超過する場合は全 4 指標（ノード数・SVG 要素数・配列点数・`setBaseSteps` および式評価中の `RichEvalBudget.steps` setter を含む AST 評価ステップ）から `reclaimStalePaused` が `stale` 停止スコープの会計寄与と古い DOM を同時に退避（`RichHeavyViewport` が高さを保った軽量プレースホルダへ置換）し、スクロール復帰・フォーカス時に最新世代で再描画。`repeat` 項目パスの `:r/<encodedKey>/` と `pruneRepeatChildren` により、1,100 件同士の非重複 `repeat` 切替・画面内 2 グラフ間および画面内/画面外停止グラフ間（SVG 要素 100 点↔800 点・AST 評価 12,000 ステップ↔軽量式）の同時切替のいずれも新旧世代寄与が混在せず正常動作化。
  - **C02（グラフ・図解生成 SVG 要素の共通上限計上）**: `shared/rich-svg-accounting.ts`（`countChartSvgElements`・`countDiagramSvgElements`・`wrapDiagramLabel`）を新設し、サーバー動的検証（`server/src/rich/rich-validator.ts`）とブラウザ描画（`RichChartRenderer.tsx`・`NodeEdgeDiagram.tsx`・`runtime.ts` `addSvgElements`）の双方で `chart`/`node_edge_diagram` が生成する SVG 要素数を共通 `maxExpandedSvgElements`（2,000）へ計上。
  - **C03（`checklist.bindKey` 宣言済み状態キー検証）**: `server/src/rich/rich-validator.ts` で `checklist.bindKey` 指定時に既存 `checkBind` を呼び出し、未宣言キーを `RICH_UNDECLARED_STATE_KEY` として拒否。宣言済みキーの対話型チェックリストおよび `bindKey` 省略の静的チェックリストを維持。
  - **C04（混在改行での座標統一・内容照合）**: `web/src/components/shared-ui/editor/SourceEditor.tsx` で CodeMirror 内部表現をサーバー `splitLines` と同一の `\n` 論理行へ統一しつつ、編集・保存時のみ原本の LF/CRLF/混在改行を復元保持。`SourceModule.tsx` で `inspectTarget` 応答の `text` と画面上の選択ソース内容（`getSelectedText`）を照合し、不一致対象を確定しない契約へ強化。
  - **C05（表セル `sourceId` 出典解決）**: `runtime.ts` に共通 `formatRichSource` を抽出し、`RichRenderer.tsx` から `RichDataTable.tsx` へ `doc.sources` を受け渡してセル `sourceId` を出典名・`asOf`・`fetchedAt` へ解決（セル固有日時を優先、欠損値 `null`・`missingReason` 表示を維持）。
- **検証区分**:
  - `VERIFIED (REAL RUNTIME)`: `npm run typecheck`、`npm run build`、`server/tests/artifact-security-and-sandbox.test.ts`（7/7）、`server/tests/rich-state-store.test.ts`（7/7）、`server/tests/artifact-workspace-contracts.test.ts`（16/16）、`server/tests/files-and-projects.test.ts`（4/4）、`server/tests/builtin-artifact-mcp.test.ts`（17/17、skip 3）、`server/tests/rich-security-negative.test.ts`（8/8）、`server/tests/rich-svg-contract.test.ts`（3/3）、`server/tests/artifact-commit-recovery-regressions.test.ts`（16/16）。
  - `VERIFIED (REAL CHROMIUM PLAYWRIGHT)`: `e2e/rich-rendering-ceilings-and-source-pin.spec.ts`（7/7: C01・C02・画面内 2 グラフ 100↔800 切替・画面内/画面外停止グラフ 100↔800 退避＆スクロール復帰・AST 評価ステップ 12k↔軽量式の画面外停止退避＆スクロール復帰・C04・C05）、`e2e/rich-charts-and-interactions.spec.ts`（5/5）、`e2e/edit-request-lan-submission.spec.ts`（1/1）（いずれも `pc-chromium`）。
  - `UNVERIFIED`: `iphone-webkit` プロジェクト、実 `agy acp`、物理 iPhone 実機検証。

## 15. PR #38 第3回統合設計不一致修正（A01〜A09・B01〜B06・C01〜C09）

- **PR1 共通基盤・永続化・基本編集（A01〜A09）**:
  - **A01（プロジェクト原本リネーム経路）**: `ArtifactService.renameProjectFile` および `PATCH /api/projects/:projectId/files/:fileId`（所有者認可 + ライブセッション再認可）を新設。Artifact ID・履歴を維持したまま旧パス・新パス・Artifact の順序付きロック、T3 検証、`fs.linkSync` + `fsync` + `fs.unlinkSync` + `fsync` による非上書き原子置換、起動復旧（`commit-recovery.ts` `rename_project_file`）、`project_files`・`projects.context_version`・`artifact.updated`・`project.updated`・旧/新両パスの `artifact_dep_propagation_queue` 接続を統合（AI actor は 403、重複/競合は 409）。
  - **A02（相対依存パス正規化・`srcset` 解析）**: `dependency-manifest.ts` の `resolveRelativeFrom` をルート直下含め全階層で `path.posix.normalize` 適用へ統一（外部脱出・絶対パス拒否維持）。`extractSrcsetUrls` を HTML `srcset` 候補構文解析へ改修し、`data:` URL のみを個別除外して併記された正常相対画像を漏れなく登録。
  - **A03（実在 >25MiB 依存の `missing` 誤確定解消）**: `scanArtifactDependencies` の一律 25MiB `maxBytes` 上限を撤去し、`ENOENT`/`ENOTDIR` のみを `status: 'missing'` と確定。その他の読取失敗・競合・包含違反は例外として伝播させ、実在依存を欠損として誤確定しない契約へ修正。
  - **A04（CSV/TSV 最終行削除後の空 1 行復活解消）**: `csv-adapter.ts` で全行削除時（`rows.length === 0`）に 0 バイト（`''`）を書き出すよう修正し、0 行の表と空セル 1 行の表（`'\n'`）を厳密に区別。
  - **A05（ソース検索置換の `$` 展開・範囲置換の改行破壊解消）**: `adapters/base.ts` に共通 `literalSearchReplace`（単一・全置換とも `$&`/`$$`/`$1` 非展開）と `replaceLineRangePreservingLineEndings`（指定範囲外の CRLF/LF/混在改行とバイト列を完全保持）を実装し、`code`/`markdown`/`html`/`mermaid`/`svg`/`diff` の全 6 アダプターへ適用。
  - **A06（外部削除済みプロジェクト原本の作業コピー反映再作成防止）**: `replaceArtifactBytes` に `allowMissingOnDisk` を追加し、`reflectWorkingCopyToProject` から `false` を指定。ロック下および T3 直前検証で原本不在を `409 ARTIFACT_CONFLICT`（`project_original_deleted`）として拒否し、非 `ENOENT` 読取失敗の `prevRead = null` 握り潰しを廃止。
  - **A07（リッチ保存 REST のライブセッション再認可）**: `rich-routes.ts` の `save-as-artifact` から `buildLiveSessionAuthVerifier` を `RichContentService.saveBlockAsArtifact` へ渡し、入口および `ArtifactService` T3・冪等性再認可で失効セッションを拒否。
  - **A08（`prepared` 作成ジャーナル復旧時の外部作成ファイル取り込み）**: `commit-recovery.ts` で `isCreate` 除外を撤廃し、T3/T4 失敗後の `prepared` 復旧時にターゲットパスの外部実体を `ingestExternalCreatedFileOnRecovery`（共通 `ingestExistingDiskFileLocked`）経由で独立 Artifact として冪等取り込み。
  - **A09（ワーカー RSS 監視の `Rss:` + kB 比較）**: `sandbox-worker.ts` を `Rss:`（`/proc/<pid>/smaps_rollup`、フォールバック `VmRSS:` in `/proc/<pid>/status`）の kB 合算・`rssKb > rssLimitMb * 1024` 比較へ修正（PSS 誤読および MB 整数切り捨てを解消）。
- **PR2 形式別アダプター・MCP・出力（B01〜B06）**:
  - **B01（`exportArtifact` 冪等性スコープ分離）**: `exportArtifact` 入口で変換実行前に `scopeKey = artifact:<artifactId>`・入力パラメータ由来の指紋で `idempotency.execute` を実行し、`createArtifact` の `preclaimedIdempotency` で出力作成と統合。元文書更新後のリプレイでも元応答を返却。
  - **B02（MCP 構造化ソース編集のコミット前構文検証）**: `ArtifactService.editArtifact` で `actorKind === 'ai'` かつ `format === 'code'` のバッチ適用後バッファに対し JSON/YAML/XML の必須構文検証を実行し、不正構文を `422 STRUCTURAL_VALIDATION_FAILED` でコミット前拒否（正常バッチおよびユーザー直接編集は許可）。
  - **B03（XLSX 選択的数式キャッシュ無効化・3D 参照展開・構造編集スコープ化）**: `artifact_doc_worker.py` の `_extract_formula_dependencies` を `openpyxl.formula.Tokenizer` ベースへ刷新し、3D シート範囲（`SUM(Sheet1:Sheet3!A1)` 等）のシート順展開および未解析/外部/構造化テーブル/動的コロン参照の厳密 `fully_parsed=False` 判定を実装。`edit_workbook` の行列編集・シート構造編集も通常ブックでは `changed_regions` / `invalidate_3d_formulas` によるスコープ無効化を行い、無関係な正常数式キャッシュを `cached_existing` として保持（揮発・動的参照/`definedName` の全無効化・`calcChain` 3 箇所整理・`fullCalcOnLoad="1"` を維持）。
  - **B04（XLSX グリッド構造編集の実交差範囲ベース保護判定）**: `mutate_workbook_grid` のピボットテーブル・構造化テーブル（`ref`）・描画（`twoCellAnchor`/`oneCellAnchor`）・チャート（`<c:f>`）・コメント・配列/共有数式（`t != normal`）の保護判定を対象シートおよび編集範囲との実交差・シフト有無に基づいて判定するよう改修。別シートの独立した配列数式や対象シート上の非干渉領域（テーブル/描画/配列数式より後方）の行列編集を許可し、実交差時は `422 UNSUPPORTED_STRUCTURAL_MUTATION` を維持。
  - **B05（解決済みキャンセル履歴による暫定ターン束縛抑止の解消）**: `AcpClientManager.resolveUnambiguousTurnForMcp` で完了・解決済みの過去キャンセル run を除外しつつ未完了残余作業を持つ旧ブリッジは確実に競合扱いとし、内蔵 MCP の `tentativeTurn` 解決を同メソッドへ統一。
  - **B06（4MiB 超アニメーション GIF の O(1) メモリ全走査）**: `adapters/registry.ts` に `inspectGifAnimationFd`（FD 位置読み取りでフレームを全走査、`static` / `animated` / `indeterminate` の 3 値）を実装し、`ArtifactService.getCapabilities` から接続。4MiB 以降の 2 フレーム目も確実に `animated` 判定、破損/切詰 GIF は `indeterminate` として編集不可化。
- **PR3A 共通 UI・軽量リッチ UI（C01〜C09）**:
  - **C01（ネスト `form` の外側送信防止）**: `RichRenderer.tsx` に `RichFormNestingContext` を導入し、ネスト内 `form` を `<div role="form">` + `type="button"` + 内側スコープ Enter 送信として描画（不正 `<form><form>` を排除し外側 `onSubmit` 誤発火を防止）。
  - **C02（`svg_scene` tooltip `<title>` および Mermaid SVG の共通 2,000 上限計上・状態更新後再登録）**: `shared/rich-svg-accounting.ts` に `countSvgSceneElement`・`countSanitizedSvgMarkupElements` を追加し、`rich-validator.ts`・`SvgSceneRenderer.tsx`・`MarkdownContent.tsx`（直接 `MermaidBlock` および Markdown 内 `mermaid` コードブロック）の全てを `BlockRenderAccounting` へ接続。さらに `BlockRenderAccounting` に `hasScope` / `subscribeInvalidation` を追加し、直接 `mermaid` のスコープを `:lazy` へ統一したうえで、状態変更後に評価後 Mermaid コードが同一のまま維持される場合でも `MermaidBlock` が `useLayoutEffect` で SVG 要素数寄与を確実に再登録する契約へ修正。
  - **C03（軽量リッチ Markdown / Mermaid のサーバー・ブラウザ検証規則統一）**: `shared/rich-content-validation.ts` を新設し、Markdown のインライン/参照形式外部画像拒否・外部通常リンク許可・埋め込み `mermaid` 検証・Mermaid 厳格検証（directive/front-matter/v11 画像/`click`/HTML）をサーバーとブラウザで単一実装化。
  - **C04 / C05（Markdown 親相対・Revision 固定依存画像配信およびリンク解決）**: `GET /api/files/:artifactId/revisions/:rev/dep?path=<relPath>` を追加し、`MarkdownContent.tsx`・`SourceModule.tsx`・`ArtifactViewerModal.tsx`・`RequestRevisionComparison.tsx`・`WorkspaceShell.tsx` へ `artifactContext`・`onOpenArtifact`（フォールバックモーダル含む）・`onResolveError` を接続。
  - **C06（対象選択・編集依頼パネル・強調表示の状態一貫性）**: `WorkspaceShell.tsx` で新規選択開始・リビジョン/モード切替時に確定済み `target` と `jumpTarget` を即時解除し、`SpatialPinOverlay.tsx` の確定後ローカル残像を除去、`PdfModule.tsx` / `PdfCanvasCore.tsx` へ `selectedLocation` を接続。
  - **C07 / C08 / C09（KPI `delta=0`・`number_input.unit`・円/ドーナツ `colorToken`）**: `RichRenderer.tsx` で数値 `0` の `delta` をリテラル・式評価とも統一表示し、`number_input` に `unit` を描画。`RichChartRenderer.tsx` で円/ドーナツの各スライスおよび凡例スウォッチへ明示 `colorToken` を適用。
- **検証区分**:
  - `VERIFIED (REAL RUNTIME)`: `npm run typecheck`、`npm --workspace=web run build`、`python3 -m py_compile server/scripts/artifact_doc_worker.py`、`server/tests/artifact-mutation-and-provenance.test.ts`（16/16）、`server/tests/artifact-security-and-sandbox.test.ts`（7/7）、`server/tests/artifact-workspace-contracts.test.ts`（16/16）、`server/tests/artifact-core-durability.test.ts`（24/24）、`server/tests/target-identity-and-bundle-isolation.test.ts`（24/24）、`server/tests/builtin-artifact-mcp.test.ts`（14/14、skip 3）、`server/tests/edit-request-lifecycle.test.ts`（11/11）、`server/tests/artifact-commit-recovery-regressions.test.ts`（16/16）、`server/tests/adapter-verification.test.ts`（61/61、skip 1）、`server/tests/rich-security-negative.test.ts`（8/8）、`server/tests/rich-state-store.test.ts`（7/7）、`server/tests/rich-svg-contract.test.ts`（3/3）、`server/tests/files-and-projects.test.ts`（4/4）、`server/tests/frontend-architecture-conformance.test.ts`（4/4）、`server/tests/acp-transparency.test.ts`（11/11）、`server/tests/architecture-conformance.test.ts`（7/7）。
  - `VERIFIED (REAL CHROMIUM PLAYWRIGHT)`: `e2e/rich-widgets-and-markdown-links.spec.ts`（6/6: C01・C02・C02 状態更新後 Mermaid 再登録・C04/C05・C06・C07/C08/C09）、`e2e/rich-rendering-ceilings-and-source-pin.spec.ts`（7/7）、`e2e/rich-charts-and-interactions.spec.ts`（5/5）、`e2e/edit-request-lan-submission.spec.ts`（1/1）（いずれも `pc-chromium`）。
  - `UNVERIFIED`: `iphone-webkit` プロジェクト、実 `agy acp`、物理 iPhone 実機検証。

## 16. PR #38 第4回 設計適合性の根本是正（A01〜A06・B01〜B05・C01〜C07）

- **永続化・インライン生成・Diff・CSV/TSV 共通解析契約（A01〜A06）**:
  - **A01（ブロブ格納階層・履歴ルート全上位階層・途中失敗/再起動リトライの T0 永続化契約）**: `server/src/files/workspace.ts` に `fsyncFile` を追加し、`ArtifactService` の先行 `fs.mkdirSync` を撤廃して `PerUserBlobManager` へ作成責務を統一。`ensureDirWithDurableAncestors` は既存ディレクトリの存在だけで永続化済みと見なさず、ルートから対象までの全親階層を順次検証・作成・`fsyncDir` し、`syncedDirs` へ登録するのは `fsyncDir` 成功後のみとした（新規多階層作成・先行作成済み多階層・途中階層の `fsyncDir` 失敗後リトライ・プロセス再起動後リトライおよび `<userId>/blobs/<bucket>` / `staging` の全経路で永続化を保証）。既存ブロブ再利用時も `durableBlobs` 未確定なら `fsyncFile`＋`fsyncDir(bucketDir)` を完了するまで確定扱いしない契約へ統一（GC 削除時は `durableBlobs` から除去）。
  - **A02（インライン生成ファイル再保存と削除/外部変更検証）**: `ArtifactService.saveInlineGeneratedAsset` を `ArtifactLockManager` ロック下での実ファイル検証（`readContainedRegularFileNoFollowStable`・`deletedOnDisk`・ハッシュ一致）へ改修。実ファイル消失時は `replaceArtifactBytes(..., { allowMissingOnDisk: true, alreadyLocked: true })` で再生成し、外部変更時は `recordExternalSyncOnRecovery` で取り込み後に復元。あわせて `commitFileMutation` の No-Op 判定に `params.expectedPrevFingerprint` 必須条件を追加し、実ファイル消失時の同一内容再生成が 409 競合せず T0〜T7・依存伝播・通知まで整合する契約とした（プロジェクト原本反映時の `allowMissingOnDisk: false` による `project_original_deleted` 競合は維持）。
  - **A03（削除 Diff の実ファイルパス共通解釈）**: `server/src/artifacts/adapters/diff-adapter.ts` に共通 `resolveDiffFilePath` を導入し、`editHunk`・`getStructure`（`filePath` 出力）・`resolveTarget(diff_hunk)`・`resolveTarget(diff_line_range)` の全 4 経路で `newFileName === '/dev/null'` 時に `oldFileName` を実ファイルパスとして統一解決。
  - **A04 / A05 / A06（CSV/TSV 共通状態機械パーサー・座標検証・構文検証）**: `csv-adapter.ts` に状態機械ベースの `parseCsvDetailed` を実装し、引用符内セル値の `\r\n`/`\r`/`\n` を無改変保持しつつ引用符外のレコード区切りと厳密区別。`artifact-service.ts` のストリーミング CSV リーダーも同一状態機械へ統一。`CsvAdapter.applyOperations` で `set_cell`/`set_range`/`insert_row`/`delete_row`/`insert_col`/`delete_col` の負数・非整数・不正 2 次元配列を適用前に 400 拒否して部分保存を防止。`CsvAdapter.verify` の偶奇判定を廃止し、`CSV_UNCLOSED_QUOTE`・`CSV_UNEXPECTED_CHAR_AFTER_QUOTE`・`CSV_UNESCAPED_QUOTE_IN_FIELD` を検出する状態ベース構文検証へ刷新。
- **保存前構造検証・Base 能力一致・XLSX 数式 4 区分・形式整合契約（B01〜B05）**:
  - **B01（`FormatAdapter.getMandatoryStructuralChecks` 共通契約）**: `adapters/base.ts` に `getMandatoryStructuralChecks?(meta)` を定義し、`CodeAdapter`（JSON/YAML/XML）・`SvgAdapter`（`svg_encoding`, `svg_xml_syntax`）・`CsvAdapter`（`csv_encoding`, `csv_quotes`）・`DiffAdapter`（`diff_syntax`）で実装。`ArtifactService.editArtifact` のハードコード分岐を撤廃し、MCP 単一・一括編集の最終結果に対し共通入口で必須構造検証を強制（任意品質診断とは分離し通常の SVG ドラフト等は許可）。
  - **B02（Base 環境 DOCX 構造取得と能力宣言一致）**: `adapters/registry.ts` の Pure-JS DOCX `getStructure` が `blockCount`・`hasMore`・`blocks`（`blockIndex`/`type`/`text`/`paraId`）・`paragraphs`（`blockIndex`/`paraId`/`text`/`fingerprint`/`occurrenceIndex`/`duplicateCount`）を返却し、`readRange` にも `paraId` を付与。あわせて Base 環境の `docx.structure`・`xlsx.read_range` の能力宣言を `partial` へ正確に整合。
  - **B03 / C07（XLSX 空文字列数式キャッシュ 4 区分・未保存プレビュー真偽値正規化）**: `artifact_doc_worker.py`（`read_workbook_range` / `evaluate_workbook_range`）・`ooxml-target.ts`（`hasV` → `hasCachedValue`）・`adapters/registry.ts` で `<v>` 要素の有無と `t="str"` を統一判定し、`t="str"`＋空 `<v/>` を正当な `cached_existing`/`evaluated_lo`、`<v>` 欠落を `unevaluated_unsupported` と厳密区別（`0`・`FALSE`・`""`・エラー・未評価を保持）。`web/src/components/ArtifactWorkspace/formulaPreview.ts` で staged JS `boolean`（`true`/`false`）および OOXML `1`/`0`・数値文字列・`null` を正規化。
  - **B04 / B05（宣言形式・ファイル名・MIME の共通整合契約）**: `server/src/files/workspace.ts` に `CODE_OR_TEXT_EXTENSIONS` と `validateDeclaredFormatFilename` を新設し、`RichContentService.saveBlockAsArtifact`（REST/MCP 共通、`CONTENT_REQUIRED` 判定後に検証し正規 `mimeType` を伝播）および `ArtifactService.exportArtifact`（`outputRelPath` 事前検証）で共通適用。宣言形式と拡張子の不一致を `400 FORMAT_FILENAME_MISMATCH` で明示拒否。
- **PDF 全文検索・共通対象選択基盤・リッチ UI 共通会計/フォーム/図解（C01〜C07）**:
  - **C01（PDF 全文検索の全ページ走査とページング）**: `PdfNavigationPanel.tsx` の 500 一致ページ打ち切りを撤廃し、逐次読取・省メモリを維持したまま全ページを走査。100 件単位のページネーションと停止/再検索/文書変更リセットを接続。
  - **C02 / C03（共通対象選択・強調表示の明示区分と PPTX 座標継承/アフィン変換/線図形/フェイルクローズ契約）**: `PdfCanvasCore.tsx` の `highlightedForPage` で座標欠如を全体選択と同一視せず明示的 `wholePage: true` のみページ全体強調へ統一。`ooxml-target.ts`（`readPptxSlideTargets`）で `slideLayout`→`slideMaster` のプレースホルダー継承および入れ子 `<p:grpSp>`・回転（`rot`）・反転（`flipH`/`flipV`）を含む 2D アフィン変換から図形 `boundsPt` を算出し、水平線・垂直線等の正常な 1D 線図形（`width >= 0 && height >= 0 && (width > 0 || height > 0)`）を正当な座標として保持しつつ、欠損・0×0 退化図形のみ未解決と区別。`registry.ts`（`resolvePptxTarget`）・`PptxModule.tsx`（`pin` 確定・再表示・Base 変換 PDF ビュー・Full/Compact キャンバス）・`SpatialPinOverlay.tsx`（`buildPinMarkPresentation`）で点（`is-point`）・1D 線図形（`is-rect is-line-h` / `is-line-v`）・2D 矩形（`is-rect`）の強調表示契約を統一し、座標解決不能な要素は誤確定・無強調にせず `needs_review`（`element_bounds_unavailable`）および共通エラーバナーへフェイルクローズ。
  - **C04（フォーム非送信入力からの Enter 副作用遮断）**: `RichRenderer.tsx` に `isSubmittableInput` 契約を導入し、入れ子フォームおよび外側フォーム双方で `checkbox`/`radio`/`range` 等の非送信入力での Enter 操作から `onSubmit` 副作用が起動・伝播しないよう制御（明示送信ボタン・テキスト系入力・`editable_draft.saveAction` は維持）。
  - **C05（`math_block` 直接 KaTeX 描画・SVG 名前空間限定計数・Markdown/draft 内 `rehypeKatex` 会計接続・フェイルクローズ）**: `shared/rich-svg-accounting.ts` に `countEmbeddedSvgElementsInMarkup`・`countHastSvgElements` を追加し、HTML/MathML 要素を SVG 予算へ誤計上しないよう SVG 名前空間要素のみを厳密計数（SVG を含まない数式は 0）。`RichRenderer.tsx` の `math_block` は独自寸法制限（`maxSize`）を設けず既存 `rehypeKatex` と同一の KaTeX 安全設定で直接描画（`RichMathBlock`）し、`MarkdownContent.tsx` では `strictRich` 時の `markdown` / `editable_draft` プレビューに対し `rehypeKatex` 直後の HAST から生成 SVG を `${scopePath}:math` スコープへ計上（通常チャット・通常 Artifact は無変更）。`MermaidBlock` および `strictRich` Markdown 数式の双方で会計コンテキスト欠落時はフェイルクローズとし、`runtime.ts` の `setScopePaused`/`reclaimStalePaused` が `:lazy`・`:math`・`:md:math`・`:draft-md:math`・`:md:mmd:*`・`:draft-md:mmd:*` の全子スコープを一貫して停止・退避するよう統一。
  - **C06（ノードエッジ図の自己ループ破線契約）**: `NodeEdgeDiagram.tsx` に共通 `edgeStrokeProps` を抽出し、DAG ルート・直線エッジ・radial/manual 自己ループの全経路へ `strokeWidth`・`strokeDasharray`（`style === 'dashed'`）・`markerEnd` を統一適用。
- **検証区分**:
  - `VERIFIED (REAL RUNTIME)`: `npm run typecheck`、`npm --workspace=server run build`、`npm --workspace=web run build`、`python3 -m py_compile server/scripts/artifact_doc_worker.py`、`server/tests/artifact-durability-and-csv.test.ts`（19/19: A01 実 `ArtifactService` 途中階層 `fsyncDir` 失敗リトライ・多階層先行作成・ブロブ書込リトライ・A02〜A06・B01〜B05・C02/C03 PPTX レイアウト/マスター継承＆グループ/回転/反転＆水平/垂直/斜線/変形線図形 `boundsPt`＆未解決/0×0 フェイルクローズ＆点/線/矩形強調区分・C05 実 KaTeX / `MarkdownContent` 描画計数＆寸法一致・C07）、`server/tests/target-selection-registry-conformance.test.ts`（8/8）、`server/tests/rich-svg-contract.test.ts`（3/3）、`server/tests/artifact-core-durability.test.ts`（24/24）、`server/tests/target-identity-and-bundle-isolation.test.ts`（24/24）。
  - `UNVERIFIED`: Python 外部ワーカー実実行（本 VM に `openpyxl`/`libreoffice` 未導入のため `artifact_doc_worker.py` は `py_compile` 構文検証および Pure-JS 側の同等契約テストで検証）、実ブラウザ Playwright E2E（C01〜C04・C06 の DOM 実行は型検証・ビルド・コンポーネント単体契約で検証）、実電源断試験（A01 は `fsyncDir`/`fsyncFile` 失敗注入・再試行・実行順序テストで検証）、`iphone-webkit`・実 `agy acp`・物理 iPhone 実機検証。






---

## 17. PR 4 最終監査・旧実装撤去・全要件適合性確定（最終提出物）

### 17.1 旧実装撤去・重複実装 0 件検査（`ARCH-12`, `NEG-03`, `RICH-ARCH-01`, `UX-09`）

- **完全撤去済み**:
  - `web/src/components/ArtifactViewerModal.tsx` を削除。
  - `web/src/components/ArtifactWorkspace/modules/registry.ts` および `web/src/components/ArtifactWorkspace/index.tsx` から PR3A 移行シム `prototypeModuleFor` を削除。
  - `web/src/styles/index.css` から旧 `ArtifactViewerModal` 専用 CSS（`.viewer-modal`, `.viewer-body-pdf`, `.pptx-viewer-wrap`, `.viewer-title-group`, `.viewer-footer`, `.viewer-footer-actions`, `.viewer-search-row`, `.viewer-truncation-bar`, `.viewer-code-pre`, `.viewer-img`, `.viewer-video`, `.viewer-table-scroll`, `.viewer-table`, `.viewer-pagination`, `.image-zoom-button`, `.viewer-image-error`, `.viewer-link-error`, `.viewer-project-select`, `.media-zoom-wrap`, `.media-zoom-toolbar`, `.media-zoom-scroll`, `.media-zoom-canvas`, `.code-viewer-controls`）を削除。
  - `e2e/ui-layout-and-zoom.spec.ts` および `e2e/helpers/layoutAudit.ts` の旧 `.viewer-modal` / `.viewer-footer-actions` / `.media-zoom-scroll` フォールバックを撤去。
- **自動適合性・陰性自己テスト（`server/tests/frontend-architecture-conformance.test.ts`）**:
  - `ARCH-11 / ARCH-12 / RICH-ARCH-01`: コンポジションルート（`modules/registry.ts`）除去グラフで逆依存 0 件・形式モジュール間依存 0 件・循環依存 0 件、`pdfjs-dist`・`UnifiedViewerZoomShell`・`d3-scale`/`d3-shape`・`@dagrejs/dagre`・`@codemirror/*` の単一所有、および旧モーダル/旧 CSS/移行シム 0 件を常時検証。
  - `NEG-03`: 別名再エクスポート（`export { Modal as ArtifactViewerModal }`）、重複 `UnifiedViewerZoomShell`、重複 `pdfjs-dist`/`d3-scale`、旧 `.viewer-modal` CSS を意図的注入し、検出器が確実に失敗することを確認。
  - `NEG-04`: 推移的シェル迂回・形式モジュール間参照・循環依存の注入検出を確認。
  - `UX-09`: 全 `web/src/**/*.{ts,tsx}` の JSX テキストおよび `title`/`aria-label`/`placeholder`/`alt` 属性を AST 走査し、開発フェーズ名・要件 ID・内部 MCP ツール名の露出 0 件を確認（陰性注入テスト含む）。

### 17.2 性能・最低導入条件・有界性検証（`PERF-01`〜`PERF-06`、`server/tests/resource-governance-and-bounds.test.ts` ＋ E2E）

※検証条件・合格条件および最新実測の詳細は **§20** を参照。性能ベンチマーク（RAM ラダースイープ・全体ピーク計測・gzip 容量ベンチマーク・LCP/500ms/60fps/RAIL 固定時間基準）は改訂版設計書 §4.2・§11.1 に従い廃止済み。

| 要件 ID | 検証層（設計属性） | 検証項目（改訂版設計書 §4.2・§11.1 準拠） | 実装状況 | 検証結果ステータス（§11.3） |
| --- | --- | --- | --- | --- |
| **`PERF-01`** | `L2`, `L3`, `L5` | **(a) 安全停止・予算解放**: `MemAvailable < 400 MiB`（`399` 拒否 / `400` 許可）・cgroup 実残余 `0 MiB` 拒否・重み予算飽和時の即座の `503 RESOURCE_BUSY`（無期限待機なし）と解放後復帰。<br>**(b) 最低導入条件（`1 GB RAM / 1/8 OCPU = 0.25 vCPU`・事前ビルド済み `server/dist`＋`web/dist`・ACP 同時実行数 1）**: Docker cgroup v2 隔離コンテナ上で通常チャット（Mock ACP）・既存閲覧 4 形式（実内容確認）・Markdown 編集保存・対象同一性解決・軽量リッチ UI 作成/取得（ドキュメント内容確認）・予算飽和中の追加ワーカー `503` 拒否と並行チャット/閲覧完走。<br>**(c) 全 24 登録対象指定方式**: 動的予算スケーリング＋全 13 形式 24 方式の実ファイル解決（`resource-governance-and-bounds.test.ts`） | 実装済み | `L2`/`L3`（Docker cgroup v2・事前ビルド済みバンドル・DB/FS・Pure-JS/Rich/対象解決）: **`VERIFIED (REAL RUNTIME)`**、`L3`（ACP 部分）: **`VERIFIED (MOCK / EMULATION)`**、`L5`（実 `agy acp` バイナリ稼働）: **`UNVERIFIED`** |
| **`PERF-02`** | `L1`, `L3` | `L1`: §4.2 規範既定値（`600,000ms` / `1,800,000ms` / `minMemAvailableMb=400` / RSS `768MB`・`512MB` / 出力 `512MB`）。<br>`L3`: 実 `DocWorkerSandbox` タイムアウト・RSS 超過 `SIGKILL`・スロット重み `0` 解放・一時ディレクトリ残存 `0` 件、および `bwrap` 利用可能環境での PID 名前空間孫プロセス掃討＋`--unshare-net` 実測 | 実装済み | **`VERIFIED (REAL RUNTIME)`**（`L1` 既定値＋`L3` 実子プロセス `SIGKILL`・一時ディレクトリ完全削除；`bwrap` 非搭載環境での strict `bwrap` 項目のみ `UNVERIFIED` として分離） |
| **`PERF-03`** | `L3`, `L4` | `L3`: `web/dist/index.html` の初期ロード JS 静的 import 閉包（entry + `modulepreload` + 再帰 `import`）に重量級形式モジュール・依存シグネチャ混入 `0` 件、`ArtifactWorkspace`・`RichBlockCard` の別チャンク分割。<br>`L4`（製品ビルド `4173`）: 通常チャット初期読込で重量級チャンク取得 `0` 件、必要時遅延読込の成立 | 実装済み | `L3`: **`VERIFIED (REAL RUNTIME)`**、`L4`: **`VERIFIED (MOCK / EMULATION)`** |
| **`PERF-04`** | `L1`, `L4` | `L1`: `RichStateStore` 連続更新の最終計算一致・非購読キー通知 `0` 件。<br>`L4`（製品ビルド `4173`）: 実ブラウザ連続操作の最終状態反映、ローカル操作時通信 `0` 件、`IntersectionObserver` 画面外 `svg_scene` 停止/復帰、10,000 行仮想 `data_table` DOM 有界性＋実スクロール・ソート順序反転 | 実装済み | `L1`: **`VERIFIED (REAL RUNTIME)`**、`L4`: **`VERIFIED (MOCK / EMULATION)`** |
| **`PERF-05`** | `L2`, `L3` | `PerUserBlobManager` SHA-256 重複排除 100%＋リース保護付き同期 GC＋解放後回収＋リッチ回答専用容量制限廃止 | 実装済み | **`VERIFIED (REAL RUNTIME)`** |
| **`PERF-06`** | `L3`, `L4` | `L3`: サーバー `ARTIFACT_CACHE_MAX_MB=512`（単一出力超過の安全拒否＋新規生成物の自己エビクト防止）・製品 `viewerCache` 全インスタンス＋タイル LRU 上限厳守・全解放・単調増加ガード。<br>`L4`（製品ビルド `4173`）: 60 頁 PDF・1,500 行 XLSX・4 リッチブロックの反復開閉（アンマウント/再マウント含む）後のキャンバス・DOM・リスナー解放と有界性 | 実装済み | `L3`: **`VERIFIED (REAL RUNTIME)`**、`L4`: **`VERIFIED (MOCK / EMULATION)`** |

### 17.3 全要件 ID 最終トレーサビリティ台帳（設計書 §11.2 全 111 有効要件、`MCP-21` は廃止・欠番）

※`L4` のうち製品ビルド（`web/dist`: `vite preview` `4173` / Fastify `srv.baseUrl`）で検証するスイート（`workspace-viewports-themes-and-bounds.spec.ts`, `workspace-launch-and-state-preservation.spec.ts`, `ui-layout-and-zoom.spec.ts`, `pdf-zoom-invariants.spec.ts`, `artifact-real-file-editing.spec.ts` の `pptx` グループ）と、開発ハーネス（`4174`）で形式別実ファイル往復・コンポーネント網羅を検証するスイート（`artifact-real-file-editing.spec.ts` の `pptx` 以外, `rich-component-catalog.spec.ts`, `rich-inline-rendering.spec.ts`, `base-chatui-viewer-and-targeting.spec.ts`）を明確に区別して記載する。

| 要件 ID | 検証層 | 合格条件要約 | 主検証スイート | 検証結果ステータス（§11.3） |
| --- | --- | --- | --- | --- |
| `ARCH-01` | `L1`, `L2` | 全永続状態が単一 SQLite（`WAL` + `synchronous=FULL`）に集約 | `architecture-conformance.test.ts`, `artifact-core-durability.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-02` | `L1`, `L2` | プロジェクト原本とチャット作業コピーの論理分離・由来追跡 | `artifact-core-durability.test.ts`, `builtin-artifact-mcp.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-03` | `L1`, `L2` | 同一 FS 原子置換・異 FS（中間サブマウント含む）`503` 拒否 | `artifact-core-durability.test.ts`, `artifact-platform-final-regressions.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-04` | `L1`, `L2` | `IdempotencyCoordinator` による重複要求収束・不一致 `409` | `artifact-core-durability.test.ts`, `artifact-platform-final-regressions.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-05` | `L2` | コミットジャーナル T0〜T7 全障害点復旧と隔離収束 | `artifact-core-durability.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-06` | `L2` | `PerUserBlobManager` 重複排除・リース保護・GC 安全性 | `artifact-core-durability.test.ts`, `resource-governance-and-bounds.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-07` | `L2` | `user_seq` 連番同期・欠落補完・スナップショット再同期 | `concurrency-and-sync.test.ts`, `web-user-sequence.test.ts`, `artifact-and-rich-invariants.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-08` | `L2`, `L3` | Revision 固定 immutable 配信・単調キャッシュガード | `viewer-cache.test.ts`, `artifact-core-durability.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-09` | `L1`, `L2` | 14 形式アダプター単一契約・アダプター間非依存・能力申告統一 | `architecture-conformance.test.ts`, `artifact-capabilities.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-10` | `L2`, `L3` | 3 実行プロファイル自動判定と `Base ChatUI` 非退行 | `layout-mode-and-sandbox.test.ts`, `resource-governance-and-bounds.test.ts`, `base-chatui-viewer-and-targeting.spec.ts` | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `ARCH-11` | `L1` | 単一コンポジションルート（`modules/registry.ts`）・逆依存/相互依存/循環依存 0 | `frontend-architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-12` | `L1`, `L4` | 旧 `ArtifactViewerModal`/旧 CSS/移行シム完全撤去・全 4 起動経路統一 | `frontend-architecture-conformance.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `ARCH-13` | `L1` | 共通 UI 実共用（`PdfCanvasCore`, `UnifiedViewerZoomShell`, `RichChartRenderer`, `NodeEdgeDiagram`, `shared-ui/editor`） | `frontend-architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-14` | `L1`, `L2` | テスト専用固定資産の製品 `dist` 除外・サーバー成果物起動整合 | `architecture-conformance.test.ts`, `resource-governance-and-bounds.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `ARCH-15` | `L2`, `L5` | ACP 透過性・`--disable-telemetry`・ネイティブ挙動非改変 | `acp-transparency.test.ts`, `scripts/verify-real-agy-artifact-mcp.mjs` | `L2: VERIFIED (MOCK / EMULATION)` / `L5: UNVERIFIED` |
| `RICH-ARCH-01` | `L1` | 軽量リッチ UI 共通描画層と ArtifactWorkspace の単一所有・非循環 | `frontend-architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `RICH-ARCH-02` | `L1`, `L2` | 宣言的 `RichDocumentV1` スキーマ・Pure-TS AST 評価（`eval`/任意 script 遮断） | `rich-security-negative.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `RICH-ARCH-03` | `L1`, `L2` | 静的＋動的上限（展開後 10k ノード/10k SVG/100k AST/2MB state）と評価後検証 | `rich-security-negative.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `RICH-ARCH-04` | `L1`, `L4` | クライアント完結 `RichStateStore`・ローカル操作時通信 0 件 | `rich-state-store.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-ARCH-05` | `L1`, `L4` | 副作用アクションの明示トリガー限定・確認ダイアログ | `rich-explicit-actions.test.ts`, `rich-component-catalog.spec.ts`（開発 `4174`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-ARCH-06` | `L2`, `L4` | Base ChatUI でのリッチ UI 全機能動作・専用版管理/容量制限なし | `artifact-limits-and-zip-safety.test.ts`, `base-chatui-viewer-and-targeting.spec.ts`（開発 `4174`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-ARCH-07` | `L2`, `L3` | 初期ロードチャンク分離・画面外描画停止・通常チャット削除連動 | `resource-governance-and-bounds.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `PIN-01` | `L1`, `L2` | 共通選択登録表（13 形式 24 方式）の UI/REST/MCP/能力 API 一致 | `target-selection-registry-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `PIN-02` | `L2`, `L3` | 全 24 登録対象指定方式の解決・依頼作成・送信・再解決一貫性 | `resource-governance-and-bounds.test.ts` (`PERF-01c`), `edit-request-lifecycle.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `PIN-03` | `L2`, `L4` | 対象変更/移動/削除時のフェイルクローズ（`needs_review`/`stale`） | `edit-request-lifecycle.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `PIN-04` | `L2`, `L4` | 先に保存して依頼・保存済み版へ依頼・下書き復帰・依頼編集/並替/削除 | `edit-request-lifecycle.test.ts`, `base-chatui-viewer-and-targeting.spec.ts`（開発 `4174`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `PIN-05` | `L2`, `L5` | `edit_request_mark_applied`→`applied_unverified`・ユーザー明示確認→`resolved` | `edit-request-lifecycle.test.ts`, `builtin-artifact-mcp.test.ts`, `scripts/verify-real-agy-artifact-mcp.mjs` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `PIN-06` | `L2`, `L4` | プロジェクト原本のチャット作業コピー編集・原本書込 `403`・競合解決 | `builtin-artifact-mcp.test.ts`, `workspace-integration-and-sync.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-01` | `L1`, `L4` | レイアウト系ノード（`stack`/`grid`/`columns`/`responsive_box` 等）描画 | `rich-component-catalog.spec.ts`（開発 `4174`）, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-02` | `L1`, `L4` | 表示系ノード（`text`/`markdown`/`stat`/`kpi_card`/`data_table`/`source_attribution` 等） | `rich-component-catalog.spec.ts`（開発 `4174`）, `rich-security-negative.test.ts` | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-03` | `L1`, `L4` | 10 種チャート（`line`〜`combo`）・欠損値・出典・選択連動 | `rich-charts-and-interactions.spec.ts`（開発 `4174`）, `rich-component-catalog.spec.ts` | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-04` | `L1`, `L4` | `svg_scene`/`node_edge_diagram`/`mermaid` 描画・拡大・安全検証 | `rich-svg-contract.test.ts`, `rich-security-negative.test.ts`, `rich-component-catalog.spec.ts`（開発 `4174`） | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-05` | `L1`, `L4` | 入力/制御系ノード（`slider`/`select`/`tabs`/`form` 等）状態双方向連動 | `rich-state-store.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-06` | `L1`, `L4` | メディア/文書系（`editable_draft`/`code_block`/`diff_block`/`math_block`/`media_asset`） | `rich-component-catalog.spec.ts`（開発 `4174`）, `rich-security-negative.test.ts` | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-07` | `L1`, `L2`, `L4` | `agy-rich://` 参照解決・コードブロック内誤解釈防止・他チャット拒否 | `artifact-and-rich-invariants.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `RICH-08` | `L1`, `L4` | 動的式依存グラフ（状態→計算→チャート/SVG/KPI 出力）と循環検出 | `rich-security-negative.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `ACP-01` | `L2`, `L4` | 2 層ターン関連付け（`confirmed_by_tool_call` のみ自動添付、`tentative_sole_turn`/`unattached` 非自動添付） | `acp-transparency.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `VERIFIED (MOCK / EMULATION)` |
| `ACP-02` | `L2`, `L5` | `session/load`・`session/resume` 整合・外部 MCP 非干渉・応答非改変 | `acp-transparency.test.ts`, `builtin-artifact-mcp.test.ts`, `scripts/verify-real-agy-artifact-mcp.mjs` | `L2: VERIFIED (MOCK / EMULATION)` / `L5: UNVERIFIED` |
| `FUNC-01` | `L2`, `L3`, `L4`, `L5` | PPTX 解析・レイヤー分解編集・SmartArt 調査準拠・SSIM/MAE 検証 | `artifact_doc_worker_test.py`, `artifact-real-file-editing.spec.ts`（`pptx`: 製品ビルド `web/dist`） | `L2`/`L3`/`L4`（Full Runtime＋製品ビルド実行分）: `VERIFIED (REAL RUNTIME)` / `L5` Office 実機: `UNVERIFIED` |
| `FUNC-02` | `L2`, `L3`, `L4`, `L5` | DOCX 構造編集・見出し/表/画像・保護要素保持・レイアウト検査 | `artifact_doc_worker_test.py`, `artifact-real-file-editing.spec.ts`（開発 `4174`） | `L2`/`L3`: `VERIFIED (REAL RUNTIME)`（Full Runtime 実行分） / `L4`: `MOCK/EMULATION` / `L5` Office 実機: `UNVERIFIED` |
| `FUNC-03` | `L2`, `L3`, `L4`, `L5` | XLSX 仮想グリッド・数式 4 区分・別シート参照・文字切れ検査 | `artifact_doc_worker_test.py`, `artifact-real-file-editing.spec.ts`（開発 `4174`） | 同上 |
| `FUNC-04` | `L2`, `L4` | CSV/TSV Pure-JS 編集・フィルタ・O(1) 単一セルストリーミング | `artifact-durability-and-csv.test.ts`, `base-chatui-viewer-and-targeting.spec.ts`（開発 `4174`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-05` | `L2`, `L3`, `L4` | PDF 閲覧・検索・ズーム不変条件・対象指定（頁/本文/ピン/領域） | `pdf-zoom-invariants.spec.ts`（製品 `4173`）, `artifact-real-file-editing.spec.ts`（開発 `4174`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-06` | `L2`, `L4` | Image 閲覧・拡大・簡易注釈・座標対象指定 | `artifact-and-rich-invariants.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-07` | `L2`, `L4` | SVG 構造/視覚編集・`preserveAspectRatio` 座標整合・XSS/重なり検証 | `adapter-verification.test.ts`, `artifact-and-rich-invariants.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-08` | `L2`, `L4` | HTML 隔離プレビュー・`draftToken` 統一・スクロール位置復元・CSP 検証 | `adapter-verification.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-09` | `L2`, `L4` | Markdown Pure-JS 編集・厳格サニタイズ・PDF/DOCX 変換（Compact/Full） | `adapter-verification.test.ts`, `base-chatui-viewer-and-targeting.spec.ts`（開発 `4174`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-10` | `L2`, `L4` | Code 編集・構文検証（JSON/YAML/XML）・検索/折り返し | `adapter-verification.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-11` | `L2`, `L4` | Diff `@codemirror/merge` 比較・ハンク移動・対象指定 | `artifact-and-rich-invariants.test.ts`, `frontend-architecture-conformance.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-12` | `L2`, `L4` | Mermaid strict 描画・行エラー検証・SVG 出力 | `adapter-verification.test.ts`, `builtin-artifact-mcp.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-13` | `L2`, `L4` | Media（音声/動画）閲覧・再生位置維持・時間区間対象指定（Base 編集不可） | `edit-request-lifecycle.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-14` | `L2`, `L4` | Binary 安全閲覧（メタデータ/ダウンロード）・対象指定拒否 | `target-selection-registry-conformance.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `FUNC-15` | `L2`, `L4` | 別名保存（`save-as` 原子性・冪等性・既存保護）＋プロジェクト反映競合解決 | `artifact-platform-final-regressions.test.ts`, `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `MCP-01` | `L2`, `L5` | `artifact_list`（チャット/プロジェクト一覧） | `builtin-artifact-mcp.test.ts`, `scripts/verify-real-agy-artifact-mcp.mjs` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-02` | `L2`, `L5` | `artifact_get_meta`（版/メタデータ取得） | 同上 | 同上 |
| `MCP-03` | `L2`, `L5` | `artifact_get_structure`（形式別構造取得） | 同上 | 同上 |
| `MCP-04` | `L2`, `L5` | `artifact_read_range`（部分読取・サイズ保護） | 同上 | 同上 |
| `MCP-05` | `L2`, `L5` | `artifact_search`（本文/構造検索） | 同上 | 同上 |
| `MCP-06` | `L2`, `L5` | `artifact_create`（新規作成・冪等性・原本保護） | 同上 | 同上 |
| `MCP-07` | `L2`, `L5` | `artifact_edit`（構造編集・楽観ロック・冪等性） | 同上 | 同上 |
| `MCP-08` | `L2`, `L5` | `artifact_save_as`（別名保存・原子編集・冪等性） | `builtin-artifact-mcp.test.ts`, `artifact-platform-final-regressions.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-09` | `L2`, `L5` | `artifact_delete`（安全削除・原本保護 `403`） | `builtin-artifact-mcp.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-10` | `L2`, `L5` | `artifact_render`（PNG/PDF 描画・16MiB 上限・`503 SANDBOX_REQUIRED`） | `builtin-artifact-mcp.test.ts`, `artifact-platform-final-regressions.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-11` | `L2`, `L5` | `artifact_verify`（品質/視覚/レイアウト検証） | `builtin-artifact-mcp.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-12` | `L2`, `L5` | `artifact_export`（形式変換・大規模タイムアウト） | `builtin-artifact-mcp.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-13` | `L2`, `L5` | `artifact_capabilities`（プロファイル別能力申告） | `builtin-artifact-mcp.test.ts`, `artifact-capabilities.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-14` | `L2`, `L5` | `edit_request_list`（送信済み依頼一覧） | `builtin-artifact-mcp.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-15` | `L2`, `L5` | `edit_request_get`（対象再解決・領域画像・ライブ権限取消無副作用） | `builtin-artifact-mcp.test.ts`, `artifact-platform-final-regressions.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-16` | `L2`, `L5` | `edit_request_mark_applied`（`applied_unverified` 遷移） | `builtin-artifact-mcp.test.ts`, `edit-request-lifecycle.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-17` | `L2`, `L5` | `rich_capabilities`（単一ソース契約・ノード/式/アクション/上限返却） | `builtin-artifact-mcp.test.ts`, `artifact-platform-final-regressions.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-18` | `L2`, `L5` | `rich_validate`（保存前検証・構造エラー返却） | `builtin-artifact-mcp.test.ts`, `rich-security-negative.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-19` | `L2`, `L5` | `rich_create`（Eager `alwaysLoad`・利用指針＋SSOT 導出完全契約・`agy-rich://` 返却） | `builtin-artifact-mcp.test.ts`, `artifact-platform-final-regressions.test.ts`, `scripts/verify-real-agy-artifact-mcp.mjs` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-20` | `L2`, `L5` | `rich_get`（チャット内ブロック取得・他チャット拒否） | `builtin-artifact-mcp.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `MCP-22` | `L2`, `L5` | `rich_save_as_artifact`（リッチブロックの Artifact 保存・ライブ権限検証） | `builtin-artifact-mcp.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `UX-01` | `L4`, `L5` | 全 4 起動経路の一貫 UX と主要ワークフロー操作性 | `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `L4: VERIFIED (MOCK / EMULATION)` / `L5: UNVERIFIED` |
| `UX-02` | `L4`, `L5` | PC（`1280×720`〜`2560×1440`）・iPhone（`375×812`〜`430×932`）折り返し/横溢れ 0 | `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`）, `ui-layout-and-zoom.spec.ts`（製品 `4173`） | `L4: VERIFIED (MOCK / EMULATION)` / `L5: UNVERIFIED` |
| `UX-03` | `L4` | ライト/ダーク両テーマ・WCAG 2.1 AA コントラスト（通常チャット＋全 14 形式ビューアー） | `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `VERIFIED (MOCK / EMULATION)` |
| `UX-04` | `L4` | キーボード操作・ARIA `role="dialog"`・フォーカス管理 | `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `VERIFIED (MOCK / EMULATION)` |
| `UX-05` | `L4` | リアルタイム更新時の 8 状態維持（頁/スクロール/ズーム/モード/検索/選択/下書き/再生位置） | `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`） | `VERIFIED (MOCK / EMULATION)` |
| `UX-06` | `L4` | 競合解決ダイアログ（直接編集・プロジェクト反映双方の最新差分表示・承認版固定上書き・別名保存） | `workspace-launch-and-state-preservation.spec.ts`（製品 `4173`）, `workspace-integration-and-sync.test.ts` | `L2: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `UX-07` | `L4` | PPTX レイヤー分離キャンバス視覚一致（SSIM ≥ 0.95 / MAE ≤ 5 / ゴースト 0） | `artifact-real-file-editing.spec.ts`（`pptx`: 製品ビルド `web/dist`） | `VERIFIED (REAL RUNTIME)`（Full Runtime＋製品ビルド実行分） |
| `UX-08` | `L4` | 統一ズーム/パン不変条件（ジェスチャ中再描画 0・確定後可視頁限定描画・焦点精度） | `pdf-zoom-invariants.spec.ts`（製品 `4173`） | `VERIFIED (MOCK / EMULATION)` |
| `UX-09` | `L1`, `L5` | UI 文言からの開発フェーズ名・要件 ID・内部 MCP ツール名・内部 op 名露出 0 | `frontend-architecture-conformance.test.ts` | `L1: VERIFIED (REAL RUNTIME)` / `L5: UNVERIFIED` |
| `UX-10` | `L1`, `L4` | ユーザー向けエラー分類・非破壊ガイド・`responsive_box` 端末別レイアウト適用 | `frontend-architecture-conformance.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `PERF-01` | `L2`, `L3`, `L5` | 最低導入条件（1 GB RAM / 1/8 OCPU・事前ビルド済み）稼働・安全停止・全 24 方式解決 | `resource-governance-and-bounds.test.ts` | `L2`/`L3`: `VERIFIED (REAL RUNTIME)`（ACP は Mock） / `L5: UNVERIFIED` |
| `PERF-02` | `L1`, `L3` | 規範既定値・ワーカー強制終了・予算解放・一時領域残存 0 | `resource-governance-and-bounds.test.ts` | `VERIFIED (REAL RUNTIME)`（`bwrap` 非搭載環境での strict 項目は `UNVERIFIED` 分離） |
| `PERF-03` | `L3`, `L4` | 初期静的 import 閉包＋初期ブラウザ取得への重量級チャンク非混入 | `resource-governance-and-bounds.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L3: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `PERF-04` | `L1`, `L4` | 状態伝播・連続操作反映・画面外停止復帰・10,000 行仮想テーブル有界性 | `resource-governance-and-bounds.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L1: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `PERF-05` | `L2`, `L3` | ブロブ重複排除・リース保護 GC・リッチ専用容量上限なし | `resource-governance-and-bounds.test.ts`, `rich-security-negative.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `PERF-06` | `L3`, `L4` | サーバー/クライアントキャッシュ上限厳守（自己エビクトなし）・反復開閉後解放 | `resource-governance-and-bounds.test.ts`, `artifact-platform-final-regressions.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`（製品 `4173`） | `L3: VERIFIED (REAL RUNTIME)` / `L4: MOCK/EMULATION` |
| `SEC-01` | `L2` | 認証・RBAC・CSRF・ログアウト失効・セッション境界 | `auth-and-rbac.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `SEC-02` | `L2` | ユーザー/チャット間データ隔離・他チャット `agy-rich://` / Artifact 遮断 | `builtin-artifact-mcp.test.ts`, `artifact-security-and-sandbox.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `SEC-03` | `L2` | 全入出力 `O_NOFOLLOW`・パストラバーサル/symlink/hardlink 遮断 | `artifact-security-and-sandbox.test.ts`, `artifact-core-durability.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `SEC-04` | `L2`, `L3` | `bwrap --unshare-all --unshare-net` 隔離・無許可非隔離時 `503 SANDBOX_REQUIRED` | `artifact-security-and-sandbox.test.ts`, `resource-governance-and-bounds.test.ts`, `artifact-platform-final-regressions.test.ts` | `bwrap` 利用可能 Linux ホスト: `VERIFIED (REAL RUNTIME)` / 非搭載環境: `UNVERIFIED` 分離 |
| `SEC-05` | `L1`, `L2` | Zip 爆弾（2,000/2,001 厳密境界・展開総量 512MB）・XXE/外部エンティティ遮断 | `artifact-limits-and-zip-safety.test.ts`, `artifact_doc_worker_test.py` | `VERIFIED (REAL RUNTIME)` |
| `SEC-06` | `L1`, `L2` | リッチ UI 式/Markdown/SVG/URL の厳格境界値（HTML エンティティ/エスケープ迂回・100,000/100,001 AST ステップ含む） | `rich-security-negative.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `SEC-07` | `L2`, `L4` | HTML ビューアー `sandbox="allow-scripts"` 不透明オリジン・CSP・スクリプト非漏洩 | `sandbox-and-drafts.test.ts`, `adapter-verification.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `SEC-08` | `L2` | 内蔵 MCP スコープ付きトークン・ライブ権限取消時の無副作用保証 | `builtin-artifact-mcp.test.ts`, `artifact-platform-final-regressions.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `SEC-09` | `L2` | プロジェクト原本への MCP 直接書込/削除 `403` 拒否 | `builtin-artifact-mcp.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `SEC-10` | `L2` | 外部 URL / 画像フェッチ遮断・`open_external_url` スキーム検証 | `rich-security-negative.test.ts`, `rich-explicit-actions.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-01` | `L1` | メタテスト: アダプター間直接依存注入を検出器が失敗させること | `architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-02` | `L1` | メタテスト: 独立 SQLite/独自保存経路注入を検出器が失敗させること | `architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-03` | `L1` | メタテスト: 旧モーダル再エクスポート/旧 CSS/重複所有（実所有者共存下）注入を検出 | `frontend-architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-04` | `L1` | メタテスト: シェル逆依存/形式間依存/`format→registry→format` 循環依存注入を検出 | `frontend-architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-05` | `L1` | メタテスト: テスト資産の本番 `dist` 混入注入を検出 | `architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-06` | `L1` | 異常系回帰: リッチ UI 禁止関数・プロトタイプ汚染・`eval` 相当式を拒否 | `rich-security-negative.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-07` | `L1` | 異常系回帰: 静的/動的上限超過（100,001 AST ステップ等）・循環 `computed` を拒否 | `rich-security-negative.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-08` | `L1` | 異常系回帰: 展開後 SVG 10,000 超・実行時 state 2MB 超・評価後危険 URL/ID を拒否 | `rich-security-negative.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-09` | `L1` | 異常系回帰: 非明示トリガーからの副作用アクション発火を拒否 | `rich-security-negative.test.ts`, `rich-explicit-actions.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-10` | `L1`, `L2` | 異常系回帰: 異 FS・ロック競合・ジャーナル中断・冪等キー不一致を安全拒否 | `artifact-core-durability.test.ts`, `artifact-platform-final-regressions.test.ts` | `VERIFIED (REAL RUNTIME)` |
| `NEG-11` | `L1` | メタテスト: 内部用語露出・登録表不整合の意図的注入を検出器が失敗させること | `architecture-conformance.test.ts`, `frontend-architecture-conformance.test.ts` | `VERIFIED (REAL RUNTIME)` |

### 17.4 `UNVERIFIED (REQUIRES REAL AGY / PHYSICAL IPHONE)` 実環境再現手順・実機確認チェックリスト

1. **実 `agy acp` 結合確認（実稼働ホスト向け）**:
   - 実行コマンド: `AGY_REAL_TEST=1 node scripts/verify-real-agy-artifact-mcp.mjs`
   - 確認観点: (a) 内蔵 MCP 21 ツール厳密一致（廃止・余分ツール不存在含む）と権限フロー、(b) `artifact_render` PNG 画像参照、(c) `agy-rich://` リッチ回答と通常 Markdown の混在生成、(d) 外部 MCP サーバー併用時の非干渉、(e) `session/load`・`session/resume` 後の履歴整合、(f) `--disable-telemetry` 付与および応答テキスト非改変。
2. **物理 iPhone（iOS Safari / PWA）実機確認チェックリスト**:
   - [ ] iPhone SE / Standard / Pro Max 実機の Safari およびホーム画面追加 PWA モードでヘッダー・コマンドバー・タブ・バッジの折り返しや横欠けがないこと。
   - [ ] 横長 PDF・画像・Mermaid・HTML ビューアーで二本指ピンチズーム・慣性スクロール・ダブルタップ拡大が破綻しないこと。
   - [ ] ソフトウェアキーボード表示時にチャット入力欄・対象指定依頼パネル・編集モードのエディタが操作可能領域内に収まること。
   - [ ] ライト/ダークテーマ切替時に SVG・グラフ・コントラスト・セーフエリア（`env(safe-area-inset-*)`）が適切に描画されること。
3. **実 Microsoft Office デスクトップアプリ確認（任意・実機向け）**:
   - [ ] 生成・編集済み PPTX / DOCX / XLSX を Microsoft PowerPoint / Word / Excel で開き、修復警告なしで閲覧・再編集・数式再計算ができること。

---

## 18. 改訂版設計書適合（リッチ回答の簡素化・専用管理の廃止・固定制限値の緩和）

PR #40 途上コミット `449d652add3b353e0b8d2035ced04121f34fc83b` を起点に、改訂版設計書の以下 3 方針を全面反映した。

1. **リッチ回答の通常チャット回答化と廃止実装の撤去**:
   - 内蔵 MCP から `rich_update`（要件 ID `MCP-21` 廃止・欠番）を撤去し、21 ツール（Artifact 13 + 対象指定 3 + 軽量リッチ UI 5）へ統一。
   - `RichContentService`・`rich-routes.ts`・`database.ts` から `updateBlock`、`listRevisions`、`rich_block_revisions` テーブル作成・書込、ユーザー別保存容量上限（`richContentMaxMb` / `RICH_QUOTA_EXCEEDED`）、および `PATCH /api/chats/:chatId/rich-blocks/:blockId`・`POST /api/chats/:chatId/rich-blocks/:blockId/inspect-target` を撤去。現行スキーマの永続化と再起動後の読み出し・新規作成を検証。
   - `shared/rich-schema.ts`・`rich-validator.ts`・`RichActionRunner.ts` から `start_pin_edit` を撤去（全 9 アクション）。
   - `shared/target-selection-registry.ts`・`target-selector-schema.ts`・`EditRequestService`・`edit-request-routes.ts`・`RichBlockCard.tsx`・`workspace.ts` からリッチ回答用 5 種セレクター（`rich_block` / `rich_node` / `rich_repeat_item` / `rich_chart_series` / `rich_table_cell`）、`server/src/edit-requests/target-resolver.ts`、およびリッチ回答の AI 編集依頼 UI を撤去し、対象指定編集を 13 ファイル形式・24 方式へ統一。
2. **固定制限値の緩和（改訂規範値への整合）**:
   - 外部ワーカー（`config.ts`, `sandbox-worker.ts`, `document-worker.ts`, `artifact_doc_worker.py`, `ooxml-target.ts`, `pdf-target.ts`, `render-cache.ts`）: 標準タイムアウト `600,000ms`（10 分）、大規模エクスポート `1,800,000ms`（30 分）、Zip 展開総量・出力ファイル・`RLIMIT_FSIZE` 上限 `512MB`。
   - 軽量リッチ UI（`rich-validator.ts`, `rich-expr-evaluator.ts`, `RichActionRunner.ts`）: JSON `4MB`、静的ノード `2,000`、ツリー深度 `32`、`repeat` 入れ子深度 `5`、配列点数 `50,000`、静的 SVG `5,000`、式長 `4,096` 文字、展開後ノード `10,000`、展開後 SVG `10,000`、AST 評価ステップ `100,000`、実行時 `state` `2MB`。
3. **検証結果（`VERIFIED (REAL RUNTIME)`）**:
   - `npm run typecheck`・`npm run build`（`web` 本番ビルド + `production-boundary` + `server` ビルド）: **0 errors**。
   - `server/tests/artifact-limits-and-zip-safety.test.ts` にて、廃止機能の拒否、緩和済み制限値の境界値・実用的入力（旧上限超・新上限内）の受理および新上限超過の拒否、旧スキーマ DB からの非破壊互換を検証済み。
   - 関連回帰テスト群（`builtin-artifact-mcp.test.ts`, `target-selection-registry-conformance.test.ts`, `rich-security-negative.test.ts`, `rich-explicit-actions.test.ts`, `rich-state-store.test.ts`, `target-identity-and-bundle-isolation.test.ts`, `workspace-integration-and-sync.test.ts`, `edit-request-lifecycle.test.ts`, `rich-svg-contract.test.ts`, `artifact-security-and-sandbox.test.ts`, `artifact-durability-and-csv.test.ts`, `resource-governance-and-bounds.test.ts`, `architecture-conformance.test.ts`, `frontend-architecture-conformance.test.ts`, `artifact-core-durability.test.ts`）全件合格（Python `lxml`・Full Runtime 依存テストは本 Base 環境では未導入のため対象外）。

---

## 19. PR #40 設計不一致監査（A01–H）修正記録

監査対象 HEAD `204ca42800d8f60535ee17cde0c91c2868efa55a` に対し、設計書（`implementation_plan.md`）との照合で特定された全不一致を以下の通り解消・検証した。

- **A01〜A04（競合解決・原本保護・ファイルアクセス）**:
  - `ConflictResolverDialog.tsx`・`WorkspaceShell.tsx` に直接編集競合・プロジェクト原本反映競合双方の差分表示、別名保存、承認 Revision 固定上書きを実装。
  - `POST /api/files/:artifactId/save-as` と `copyArtifactToProject` (`allowOverwrite: false`) で既存ファイル上書きを 409 で防止。
  - `copyArtifactToProject` を `readContainedRegularFileNoFollowStable` 経由の厳格読取へ統一し、symlink / hardlink 迂回を 403 拒否。
- **B01〜B05（リッチ回答・ACP・同期）**:
  - `RichBlockCard`・`client.ts`・`App.tsx`・`ChatView.tsx` の `saveArtifact` / `submitToChat` および `content` 転送経路を整合。
  - `GET /api/sync/snapshot` の `activeChatDetail.richBlocks` 追加、`updatedAt` マージ、コードフェンス・インラインコード内 `agy-rich://` 除外、生成順（`createdSeq, createdAt, id`）統一を実装。
- **C01〜C04（閲覧状態・Undo/Redo）**:
  - `POST /api/files/:artifactId/resolve-target` と `WorkspaceShell.tsx` により Revision 更新時の対象同一性再解決と再確認表示（別対象への自動適用禁止）を両立。
  - PDF 検索状態の維持・再検索、PPTX スライド消失時の最近傍有効位置への移動、永続 `undoState` による主体別 Undo/Redo 可否復元を実装。
- **D01〜D07（形式別編集・対象指定・UI）**:
  - 画像簡易注釈（`image.annotate`）、SVG 基本図形・文字視覚編集と `preserveAspectRatio` 座標整合・`width`/`height` のみ SVG の対象指定、HTML 未保存プレビューの `draftToken` 経由 CSP・ズームブリッジ統合、`DiffModule` の `@codemirror/merge`（`shared-ui/editor/CodeMirrorMergeDiffView.tsx` 単一所有）およびハンク移動、ステータスバーの重複反映ボタン削除（オーバーフローメニューへ集約）を実装。
- **E01〜E03（処理時間・メモリ安全性）**:
  - `document-worker.ts` から `request.json` の `timeoutMs` 経由で `artifact_doc_worker.py`（SmartArt LibreOffice 再レイアウト）および `artifact_web_renderer.mjs`（Playwright 描画）へ外側タイムアウト（10 分 / 30 分）を伝播。
  - Base 環境の Office `getStructure` / `readRange` を隔離ワーカー（`inspectArtifactTarget`）へ統一し、親プロセスの大容量読取・同期解凍を解消。
  - `openCsvCellStream` により HTTP 単一セル読取（`GET /api/files/:id/range?gridCell=true`）を O(1) メモリでストリーミング配信して正常な大容量セル取得とメモリ安全性を両立し、非ストリーミング JSON/MCP `readRange` 経路では 512 KiB 上限（413）を維持。`headerDigest`・`hashOnly` を 4KB ストリーミングハッシュ化。
- **F01〜F02（旧実装撤去・製品配布境界）**:
  - 旧 `convertPresentationToPdfCached` ラッパーを完全撤去し `renderCache.renderPresentationToPdf` へ統合。
  - `mock-acp-agent.ts`・`mock-artifact-fixtures.ts` を `server/tests/` へ移設し、通常ビルド `server/dist/` からの混入を完全排除。
- **G01〜G10・H（受入検証・適合性資料の最終完了）**:
  - **G01/G02/G08**: `frontend-architecture-conformance.test.ts` の UX-09 検査を全 21 ツール＋JSX 式/動的属性へ拡張し、`NEG-03` に `@codemirror/*`・`@dagrejs/dagre` 重複検出を追加。`rich-security-negative.test.ts` の `NEG-08` に展開後 SVG 10,000 要素超・実行時 state 2MB 超の陰性検証を追加。`server/tests/artifact-and-rich-invariants.test.ts` で A02/A04/B01/B02/B04/B05/C01/D03/D05/E03 の回帰を検証。
  - **G03（性能・低リソース）**: `server/src/artifacts/resource-governor.ts` を `process.constrainedMemory()` / `process.availableMemory()` 連携へ修正し、cgroup v2 メモリ制限下でも `detectRuntimeProfile`・`ResourceGovernor` 同時実行予算・`MemAvailable` 保護が設計書 §4.2 通り作動するようにした。`server/tests/resource-governance-and-bounds.test.ts` で (1) 模擬メモリ値（`320MB`/`128MB`）境界拒否と明確に区別したうえで、(2) Linux Docker cgroup v2 実メモリ制限コンテナ（`--memory=1800m --memory-swap=1800m`、実効 1.76 GiB `< 2.2 GiB`、Docker 不在時は `prlimit` + `--max-old-space-size`）上で `auto` → `base_chatui` 自動判定・予算 `2`・通常チャット 3 ターンおよび既存閲覧 4 形式の負荷前後非退行・`ResourceGovernor` 外部ワーカー占有中の並行 ACP 非ブロック・RSS 増分/cgroup `memory.peak < 1800MB` を実測検証し、(3) RAM 12GB 相当予算計算＋`TARGET_SELECTOR_REGISTRY` 全 24 登録対象指定方式（全 13 形式）の実ファイル `resolve-target` → 編集依頼作成 → `send-batch` → MCP `edit_request_get` (`getForAgent`) 一貫成立、および (4) 実 `DocWorkerSandbox` 250ms RSS ウォッチドッグ強制終了（`DOC_WORKER_RSS_EXCEEDED`）・製品 `viewerCache` 群＋タイル LRU の反復投入上限厳守と全解放を検証。`e2e/workspace-viewports-themes-and-bounds.spec.ts` で実 Chrome における初期表示時間・スライダー連続操作時の rAF フレーム間隔・`IntersectionObserver` 画面外 `svg_scene` 停止/復帰再描画・500 行仮想 `data_table` DOM 上限に加え、60 頁横長 PDF 全走査（`liveCanvasCount < 25`・24M px 上限・閉鎖時 canvas=0 解放）・1,500 行 XLSX 仮想グリッド実スクロール（DOM 行 `<80`・セル `<1,500`・閉鎖時 0 解放）・4 個の `RichBlockCard`（500 行仮想テーブル実スクロール）の 3 周反復閲覧および Chromium CDP `JSHeapUsedSize`/`Nodes`/`JSEventListeners` ピーク後解放と周回間収束を実測（物理 `<2.2GB` / 物理 `12GB` 実機ホストは `UNVERIFIED` として区別）。
  - **G04（UI/UX 全 14 形式×全解像度）**: `e2e/workspace-viewports-themes-and-bounds.spec.ts` で全 14 形式（PPTX/DOCX/XLSX/CSV/PDF/PNG/SVG/HTML/MD/TS/DIFF/MMD/WAV/BIN）および複数 `RichBlockCard` を、PC 5 解像度（Chromium: 1280×720〜2560×1440）・iPhone 3 解像度（CI WebKit: 375×812〜430×932）・ライト/ダーク両テーマの全組合せ（PC 140 組合せ＋iPhone 84 組合せ＋チャット/リッチ回答全組合せ）でレイアウト監査・ARIA `role="dialog"`・キーボード操作を検証（物理 iPhone 実機は `UNVERIFIED`）。
  - **G05（全 4 起動経路＋リアルタイム 8 状態維持）**: `e2e/workspace-launch-and-state-preservation.spec.ts` から条件分岐バイパス（`if (isVisible())`）を撤去し、全 4 起動経路および新 Revision 受信確認後の 8 状態（頁維持＋クランプ・スクロール・手動ズーム/フィット・モード・PDF/ソース検索・選択対象の非競合再解決 vs 競合時再確認・未保存編集＋`ConflictResolverDialog`・WAV メディア再生位置）を無条件検証。実 Chrome 検証で検出した `MediaModule.tsx` の `src` 更新と `useEffect` のレース条件を修正し、再ビルド後に全件合格を確認。
  - **G06（リッチ回答ローカル操作 vs 明示アクション）**: `e2e/workspace-viewports-themes-and-bounds.spec.ts` でログイン前から HTTP/WebSocket を監視し、スライダー・テキスト入力・チェックボックス・リセットボタン・タブ切替・ソート・テーマ切替で通信 0 件を確認したうえで、明示的 `save_to_artifact` が確認ダイアログ経由で `201` 保存・プレビュー表示まで正常動作することを確認。
  - **G07（ARCH-05 コミット障害復旧）**: `server/src/artifacts/commit-recovery.ts` でロールフォワード/`db_committed` 後の新規作成（`is_create=1`）外部同期に `recordExternalSyncOnRecovery` を用いるよう修正し、新規作成確定後の外部削除で `deleted_on_disk=1` が正しく記録される不具合を解消。`server/tests/artifact-core-durability.test.ts` で `before_T1`〜`after_T7` 全 14 段階（新規/更新 × 隔離/非隔離）および §3.2 復旧マトリクス全分岐について、実ファイル・Revision・DB・ブロブ（GC 保護含む）・ジャーナル・冪等性・Outbox の 7 整合性と復旧冪等性を網羅検証。
  - **G09（実 `agy` 再現スイート）**: `scripts/verify-real-agy-artifact-mcp.mjs` に `GET /api/mcp/builtin-artifact?scope=chat&id=<chatId>` による実サーバー公開ツール 21 件厳密一致検証を追加し、LLM 自己申告のみに依存しない証明へ強化（実 `agy` バイナリ実行自体は `UNVERIFIED (REQUIRES REAL AGY)`）。
  - **G10（適合性資料整合）**: `docs/artifact-platform-architecture.md` および本適合性レポート（§17.2・§17.3・§19）で実装状況と検証状況を明確に分離し、実 `agy`・物理 iPhone・物理低 RAM 実機・Microsoft Office 実機再開封などの未検証事項を「一部未検証」＋ `UNVERIFIED` として実測証拠と厳密一致させた。
  - **H 確認結果**: `assertRenderPng` / `region-png.ts` の PNG 16MiB 上限は MCP `image` Base64 / プレビュー応答専用であり 512MiB ファイル入出力を阻害しないため維持。親プロセス保護は E02 の Office パス渡し化と既存 `ResourceGovernor` / RSS ウォッチドッグで担保。

---

## 20. 改訂版設計書（§4.2・§10・§11）適合・リポジトリ全体テスト移行・CI 効率化記録

本節では、改訂版 `implementation_plan.md`（§4.2・§10・§11.1〜§11.3）に基づき実施した Artifact 基盤適合、リポジトリ全体のテスト移行、および CI 効率化の内容と検証結果を記録する。性能ベンチマーク、最低動作 RAM 探索（ラダースイープ）、環境全体のピークメモリ計測、過去バージョンとの性能比較、および根拠のない推奨機器構成はすべて廃止した。

### 20.1 検証条件と合格条件（§4.2・§11.1 準拠）

| 項目 | 検証条件・合格条件 |
| --- | --- |
| **最低導入条件（`PERF-01`）** | `Base ChatUI` = **1 GB RAM / 1/8 OCPU（`0.25 vCPU`）**、事前ビルド済みバンドル（`server/dist`＋`web/dist`）、ACP 同時実行数 1（`maxConcurrentAcp=1`, `maxAcpPerUser=1`）。Docker cgroup v2（`--memory=1024m --memory-swap=1024m --cpus=0.25`）かつ事前ビルド済み `server/dist`＋`web/dist` の揃った環境のみで最低導入条件の検証済みとして扱い、非隔離・未ビルド環境への暗黙フォールバックは禁止（CI で不足時は失敗、ローカルでは明示スキップ）。事前ビルド済み `web/dist/index.html` 配信、通常チャット＋モック ACP、既存閲覧、既存 Markdown ファイルの Pure-JS 編集・保存（Rev 2 永続内容一致）、登録済み `md_text_range` 対象同一性解決（`status='resolved'`・行/抜粋一致）、軽量リッチ UI REST 作成・取得がクラッシュ・ハングなく完走すること。実 `agy acp` での稼働は `L5` 未検証として区別する。 |
| **安全停止・予算解放（`PERF-01` / `PERF-02`）** | `MemAvailable < 400 MiB`（`399` 拒否 / `400` 許可）および重み予算飽和時に追加外部ワーカーのみ `503 RESOURCE_BUSY` で安全停止し、中核チャット・ACP・既存閲覧が完了すること。正常終了・失敗の双方で予算が `0` へ解放され後続処理が実行できること。タイムアウト・RSS 超過時に子プロセスへ `SIGKILL`・一時ディレクトリ残存 `0` 件であること。 |
| **遅延読込・操作反映・有界性（`PERF-03` / `PERF-04` / `PERF-05` / `PERF-06`）** | 初期 HTML / `modulepreload` および通常チャット初期読込時のネットワークスクリプト取得に重量級形式モジュール（`ArtifactWorkspace`, `RichBlockCard`, `DocxModule`, `GridModule`, `SourceEditor`, `pdf-`, `mermaid`, `cytoscape`, `elk-`）が混入しないこと（gzip 容量ベンチマーク・固定 4s/10s 速度基準廃止）。`RichStateStore` の状態伝播と非購読キー通知 `0` 件、実ブラウザ連続操作の最終状態反映・画面外停止/復帰・10,000 行仮想テーブル DOM 有界性（500ms / 60fps / RAIL フレーム時間ベンチマーク廃止）。ブロブ重複排除 100%・リース保護 GC・リッチ回答専用容量制限なし。サーバー/クライアントキャッシュ上限遵守と反復閲覧後の解放。 |
| **UI 最小幅境界＋代表解像度（`UX-02` / `UX-03`）** | PC 最小幅（`1280×720`）＋代表中間/最大（`1440×900` / `1920×1080` / `2560×1440`）および iPhone 最小幅（`375×812`）＋最大（`430×932`）で両テーマ・WCAG 2.1 AA コントラスト・レイアウト違反 `0` 件を確認。実ファイル LibreOffice/SSIM 処理は最小幅境界（PC `1280×720` / iPhone `375×812`）で実施し、同一実ファイル処理の全解像度反復を排除。 |
| **リポジトリ全体テスト移行（§11.1 横展開）** | 認証後機能テストの冗長な PTY ログイン起動（約 150 回）を `registerAndSeedAgy` へ統合しつつ、`auth-and-rbac.test.ts`（PTY コード貼付ログイン＋誤パスワード `401`・ログアウト失効 `401`・非管理者 `403` 境界追加）および `versioning-and-release.test.ts`（ACP `initialize` `clientInfo` 検証）でログイン経路を継続担保。`pdf-zoom-invariants.spec.ts` のフレーク要因となるフレーム時間ベンチマークを撤去し、構造的不変条件（ジェスチャ中再描画/スタイル書換 `0`・確定後可視＋隣接頁限定描画・焦点精度）へ統一。`server/dist` ビルドに `shared/dist/*.js` 同梱（`stage-shared-dist.mjs`）を追加し、実ビルド成果物の起動整合性を保証。 |
| **CI 効率化（`.github/workflows/ci-deploy.yml`, `scripts/ci-apt-cache.sh`, `server/tests/run_doc_worker_tests.py`）** | (1) `scripts/ci-apt-cache.sh`＋`actions/cache/restore@v4`＋`.deb` マニフェストハッシュ差分判定による条件付き `actions/cache/save@v4`（`APT::Keep-Downloaded-Packages`・`dpkg --force-unsafe-io`・旧版自動剪定）により、初回以降の OS 依存 `.deb` 再利用とパッケージ更新時の自動キャッシュ更新を両立。(2) Python 検証用 venv（`~/.cache/agy-doc-venv`）をジョブ間で共有キャッシュ化、Playwright キャッシュキーを `package-lock.json` 全体ハッシュから `@playwright/test` 厳密バージョンへ限定、E2E フィクスチャ生成物（`make-fixtures.py` ハッシュキー）および SmartArt フィクスチャをキャッシュ化。(3) `ui-layout-test` を `pc-chromium` / `iphone-webkit` 2 並列マトリクスへ分割して各ジョブで必要ブラウザのみ導入、`e2e/artifact-real-file-editing.spec.ts` を形式別 3 並列グループ（`pptx` / `office-pdf` / `text-tabular`）へ分割（アサーション維持）、`server/tests/run_doc_worker_tests.py` で Python 実ファイル往復 38 テストを 4 並列化、`PERF-01c` の独立セレクタ検証を 4 並列バッチ化、`playwright.config.ts` の CI ワーカー数を 4 へ調整。実測（Run `46649505250` → 初回コールドキャッシュ構築 Run `46661312211`）: ウォールクロック **`21m 25s → 6m 00s`（-72.0%）**、`ci` **`13m 41s → 6m 00s`（-56.2%）**、`ui-layout-test` **`21m 25s → 5m 37s (Chromium) / 4m 56s (WebKit)`**、総ランナー計算時間 **`35m 06s → 16m 33s`（-52.9%）**。 |

### 20.2 検証実行結果（実施記録）

| 検証項目 / スイート | 検証層 | 検証結果・根拠 | 検証結果ステータス（§11.3） |
| --- | --- | --- | --- |
| **`PERF-01a` 安全停止・予算解放境界**<br>(`resource-governance-and-bounds.test.ts`) | `L2`, `L3` | `MemAvailable=399 MiB`・実 cgroup 残余 `0 MiB` → `503 RESOURCE_BUSY`（使用重み `0`）、`400 MiB` → 許可；重み予算飽和時の即座の `503 RESOURCE_BUSY` 拒否（無期限待機なし）と解放後復帰；`computeTargetInspectionBudget(12 MiB, avail=320 MiB)` → `503`；同条件で通常 CSV Artifact・軽量リッチ UI 正常完了 | **`VERIFIED (REAL RUNTIME)`** |
| **`PERF-01b` 最低導入条件での隔離動作検証**<br>(`resource-governance-and-bounds.test.ts`) | `L3` | Docker cgroup v2（`1024 MiB` RAM / `--memory-swap=1024m` / `0.25 vCPU` = 1/8 OCPU）＋事前ビルド済みバンドル（`server/dist/app.js`＋`web/dist/index.html`、暗黙フォールバック禁止）、`maxConcurrentAcp=1`、`acpMode=mock`：`prebuiltWebServed=true`、`autoDetectedProfile=base_chatui`、`autoGovernorMaxWeight=2`、通常チャット（モック ACP）完走、既存閲覧 4 形式（実内容確認）成功、既存 `notes.md` の Pure-JS 編集・保存（Rev 2・保存内容一致）、`md_text_range` 対象同一性解決（`status='resolved'`・行 3・抜粋一致）、軽量リッチ UI REST 作成・取得（ドキュメント内容一致）、重み予算飽和（`usedWeight=2`）中の追加ワーカー `503 RESOURCE_BUSY` 拒否＋並行モック ACP・既存閲覧完走、解放後 `usedWeight=0`・後続処理成功 | `L3`（Docker cgroup v2・事前ビルド済みバンドル・DB/FS・Pure-JS/Rich/対象解決）: **`VERIFIED (REAL RUNTIME)`**<br>`L3`（ACP 部分）: **`VERIFIED (MOCK / EMULATION)`**（実 `agy acp` は `L5` 未検証） |
| **`PERF-01c` 動的予算＋全 24 登録対象指定方式**<br>(`resource-governance-and-bounds.test.ts`, `target-selection-registry-conformance.test.ts`, `builtin-artifact-mcp.test.ts`) | `L2`, `L3` | 入力規模・利用可能メモリに応じた動的予算スケーリング＋全 13 ファイル形式・全 24 登録対象指定方式の `resolve-target` → 編集依頼作成 → `send-batch` → サービス層 `EditRequestService.getForAgent` `24/24` 件合格（実 Streamable HTTP MCP 共通契約の `edit_request_get` および全 21 ツールは `builtin-artifact-mcp.test.ts`・`artifact-platform-final-regressions.test.ts` で別途検証） | **`VERIFIED (REAL RUNTIME)`** |
| **`PERF-02` 規範既定値＋実子プロセス強制終了＋厳格 `bwrap` 隔離**<br>(`resource-governance-and-bounds.test.ts`) | `L1`, `L3` | §4.2 既定値全一致；タイムアウトおよび RSS 超過（`20 MiB` vs `64 MiB`）で `SIGKILL`・実孫プロセス（`/proc/<pid>/cmdline` 観測）の終了確認・重み `0` 解放・`agy-doc-worker-*` 残存 `0` 件。`bwrap` 利用可能環境では `sandboxMode='strict'` による PID 名前空間孫プロセス掃討（`/proc` 実観測）および `--unshare-net` 外部通信遮断（`NET_BLOCKED`）を検証（`bwrap` 非搭載環境では明示的に `UNVERIFIED` として分離） | **`VERIFIED (REAL RUNTIME)`**（`bwrap` 非搭載環境での strict `bwrap` 分岐のみ `UNVERIFIED` 分離） |
| **`PERF-03` 実プロダクションバンドル静的 import 閉包＋遅延読込**<br>(`resource-governance-and-bounds.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`) | `L3`, `L4` | `L3`: `web/dist/index.html` から再帰的に辿る初期静的 import 閉包（entry + `modulepreload` + 静的 `import`）に重量級形式モジュールおよび依存ライブラリシグネチャの混入 `0` 件、`ArtifactWorkspace`・`RichBlockCard` の別チャンク分割確認。<br>`L4`（製品ビルド `4173`）: 実ブラウザ通常チャット初期読込で重量級チャンク取得 `0` 件を確認し、その後のビューアー・リッチブロック必要時読込・表示成立を検証 | `L3`: **`VERIFIED (REAL RUNTIME)`**<br>`L4`: **`VERIFIED (MOCK / EMULATION)`** |
| **`PERF-04` 状態伝播・連続操作反映・DOM 有界性**<br>(`resource-governance-and-bounds.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`) | `L1`, `L4` | `L1`: `RichStateStore` 連続更新の最終計算一致・非購読キー通知 `0` 件。<br>`L4`（製品ビルド `4173`）: 実ブラウザ連続スライダー・入力・チェックボックス・リセットの最終状態反映、ローカル操作時通信 `0` 件、画面外 `svg_scene` 停止/復帰、10,000 行仮想 `data_table` DOM 有界性＋実スクロール・ソート順序反転合格 | `L1`: **`VERIFIED (REAL RUNTIME)`**<br>`L4`: **`VERIFIED (MOCK / EMULATION)`** |
| **`PERF-05` ブロブ重複排除・リース保護 GC**<br>(`resource-governance-and-bounds.test.ts`, `rich-security-negative.test.ts`) | `L2`, `L3` | 同一 SHA-256 物理重複 `0` 件、リース中 GC 非削除、解放後回収、リッチ回答専用容量制限なし・チャット削除カスケード合格 | **`VERIFIED (REAL RUNTIME)`** |
| **`PERF-06` キャッシュ上限・反復閲覧解放**<br>(`resource-governance-and-bounds.test.ts`, `artifact-platform-final-regressions.test.ts`, `workspace-viewports-themes-and-bounds.spec.ts`) | `L3`, `L4` | `L3`: サーバー `RenderCacheManager` の単一出力超過安全拒否・新規生成物自己エビクト防止、全 `viewerCache`＋タイル LRU 上限厳守・`clearAllViewerCaches()` 後 `0` 解放。<br>`L4`（製品ビルド `4173`）: 60 頁 PDF・1,500 行 XLSX・4 リッチブロックの反復開閉（アンマウント/再マウント含む）後のキャンバス・DOM・リスナー解放と有界性合格 | `L3`: **`VERIFIED (REAL RUNTIME)`**<br>`L4`: **`VERIFIED (MOCK / EMULATION)`** |
| **最終レビュー回帰・MCP Eager 契約（`A01`〜`A18`）**<br>(`artifact-platform-final-regressions.test.ts`, `frontend-architecture-conformance.test.ts`, `rich-security-negative.test.ts`) | `L1`, `L2` | `bwrap` LibreOffice 引数整合（`/work/in`・`/work/out`）、中間サブマウント異 FS `503`＋ジャーナル中断、ライブ権限取消時無副作用、`saveArtifactAs` 冪等性/原子編集、外部ランタイム＋`bwrap` 不在時 `503 SANDBOX_REQUIRED`、MCP `instructions`＋`rich_create` (`_meta['antigravity/alwaysLoad']: true`) の SSOT 単一情報源導出（全 56 ノード/入れ子型/イベント契約/式/アクション/`RICH_LIMITS`）＋機械可読 `inputSchema`＋`rich_capabilities` 共有、Markdown エンティティ/エスケープ迂回遮断、100,000/100,001 AST 厳密境界、全件合格 | **`VERIFIED (REAL RUNTIME)`** |
| **既存機能回帰（認証/RBAC/ACP/MCP/同期/ズーム）**<br>(`auth-and-rbac.test.ts`, `acp-transparency.test.ts`, `mcp-management.test.ts`, `concurrency-and-sync.test.ts`, `pdf-zoom-invariants.spec.ts`, `ui-layout-and-zoom.spec.ts`) | `L1`, `L2`, `L4` | 認証境界（誤パスワード `401`・ログアウト失効 `401`・非管理者 `403`・CSRF `403`・PTY ログイン）、ACP 透過性・`--disable-telemetry`、MCP 権限・OAuth、WebSocket 順序保証、PDF ズーム構造不変条件（ジェスチャ中再描画 `0`・確定後可視頁限定描画・焦点精度）合格 | `L1`/`L2`: **`VERIFIED (REAL RUNTIME)`**（ACP 経路は Mock）<br>`L4`: **`VERIFIED (MOCK / EMULATION)`** |
| **残存 `UNVERIFIED` 項目（未実施理由を明示）** | `L3`, `L5` | (1) **`L5` 実 `agy acp` バイナリ結合**（`ARCH-15`, `PIN-05`, `ACP-02`, `MCP-01`〜`22`, `PERF-01` 実 `agy` 稼働・独立新規セッションでの `rich_create` Eager 実機確認）：開発・CI 環境に `agy` CLI バイナリが存在しないため未実施（`AGY_REAL_TEST=1 node scripts/verify-real-agy-artifact-mcp.mjs` で再現可能）。<br>(2) **`L5` 物理 iPhone（iOS Safari/PWA）実機・人手 UX レビュー**（`UX-01`, `UX-02`, `UX-09`）：物理端末不在のため未実施（§17.4 チェックリスト提供）。<br>(3) **`L5` 実 Microsoft Office デスクトップ再開封**（`FUNC-01`〜`03`）：デスクトップ Office 不在のため未実施。<br>(4) **`L3` 厳格 `bwrap` PID 名前空間掃討＋`--unshare-net`＋Full Runtime 結合（`PERF-02`, `SEC-04`）**: `bwrap` 非搭載環境および GitHub Actions Ubuntu ランナーの AppArmor/userns 制約下では strict `bwrap` 分岐は未実行（`bwrap` 有効な Linux 実ホストで `npm --workspace=server test -- tests/resource-governance-and-bounds.test.ts` および `AGY_REQUIRE_STRICT_ARTIFACT_RUNTIME=1` により検証可能）。 | **`UNVERIFIED`**（`FAILED` 項目は **0 件**） |




