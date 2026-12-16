# Intelligent UI：参照OSSとの操作別照合

AGY-ChatUIで実際に使える回答内UIと、参照OSSだけにある機能を分けています。**移行済**は今回の独立実装で操作が追加されたもの、**既存相当**は従来のAGY-ChatUIで同じ用途を満たすもの、**近似**は一部の操作・範囲のみ対応するもの、**未対応**は参照元の契約や実行機能を導入していないものです。OSSの記法・ランタイムやChatGPT製品との完全互換は表していません。

比較元は [thesysdev/open-intelligent-ui `068982d`][thesys] と [CopilotKit/OpenIntelligentUI `a8bb8e3`][copilot] に固定しました。thesysはOpenUI Langを使い、上流の宣言ライブラリに地図・画像検索などを拡張します。CopilotKitは、ネイティブのA2UI表と、モデルが生成したHTML・CSS・JavaScriptを動かす隔離フレームを使い分けます。AGY-ChatUIは既存の `<ui:…>`、共有スキーマ、許可された式・アクションを保ち、参照元のランタイムは組み込んでいません。現行カタログの61種類は [宣言パーサー](../shared/rich-declarative-parser.ts) と [MCP・組み込みガイドの型契約](../server/src/rich/rich-mcp-contract.ts) に基づく数です。

試験欄には照合する対象を記載しています。すべてを同一ビルドで再実行したという意味ではありません。確認済みの組み合わせと未検証の条件は末尾に分けています。

## 地図・図表・フォーム

| 操作・状態 | 判定 | AGY-ChatUIの実装と残る差 | 実装・試験 |
| --- | --- | --- | --- |
| 地図：地点の選択、分類、拡大／縮小、移動、全地点の再表示 | **移行済** | thesysの[地図本体][t-map]と同じく地点を選べます。AGYは元の配列インデックスで選択を宣言型状態に返せます。オフライン地図はマウスで移動でき、タッチは明示的な移動モードを使います。通常の縦スクロールは会話側のままです。 | [RichMap](../web/src/components/shared-ui/diagram/RichMap.tsx)、[ブラウザー操作](../e2e/qa-rich-map.spec.ts)、[データ制約](../server/tests/rich-map.test.ts) |
| 地図：地点詳細、経路、背景データ | **近似／未対応** | 地点名と座標を出し、本文側で `selectedPointBind` に連動する説明を作れます。thesysの[行程例][t-tools]でも詳しい説明は選択に連動する別カードです。AGYの破線は提示順を直線で結ぶ概略で、遠距離表示の海岸線は同梱です。参照元の外部タイル・OSRM道路経路、CopilotKitのライブ地図、住所検索・ナビゲーション・周辺写真取得は移していません。 | [地図記法](interactive-ux-adoption-ja.md#回答内の地図)、[Natural Earth出典と再生成](oss-ui-map-data.md)、[分類・座標・外部通信なし](../e2e/qa-rich-map.spec.ts) |
| 縦棒：A=20／B=40／C=60にD=35を追加、幅内で再配置、リセット | **移行済** | 実際のボタンで回答内データを更新します。元の値を残し、4本を表示幅に収め、リセットで3本に戻します。ポインター・タッチ・矢印による値の確認と、明示的な点選択は別です。 | [RichChartRenderer](../web/src/components/shared-ui/chart/RichChartRenderer.tsx)、[縦棒の追加・復帰と値の確認](../e2e/qa-chart-readout.spec.ts) |
| 主要グラフ：線・面・散布・積み上げ・円／ドーナツ等 | **既存相当／近似** | thesysの[Charts][t-gallery]やCopilotKitの[描画選択][c-router]に対応する用途を、既存の縦／横棒、積み上げ棒／面、線、散布、円／ドーナツ、複合で扱えます。軸、単位、出典、要約、異なるシリーズの表現はAGY独自の契約です。thesysの `Chart($type)` は同じノードの動的型切替ですが、AGYでは選択コントロールと `visibleWhen` で別のチャート型を切り替えます。汎用ライブラリの全機能は対象外です。 | [共有チャート型](../shared/rich-schema.ts)、[グラフの操作](../e2e/rich-charts-and-interactions.spec.ts)、[更新・凡例・フォーカス](../e2e/rich-chart-motion.spec.ts) |
| 表：値型付きソート、検索、ページ送り、行選択 | **既存相当** | 数値・日付のソート、検索、ページ送り、元インデックスによる行選択があります。thesysの[表とダッシュボード例][t-gallery]やCopilotKitの[基本A2UI表][c-table]とは行・セルの契約が異なります。XLSX/CSVの編集は既存成果物ワークスペースで行い、回答内の表をファイル編集器にはしていません。 | [RichDataTable](../web/src/components/shared-ui/display/RichDataTable.tsx)、[表の使い勝手](../e2e/rich-table-usability.spec.ts)、[成果物グリッド](../web/src/components/ArtifactWorkspace/modules/GridModule.tsx) |
| 表：2～3件の横並び比較、差分だけ表示 | **移行済** | 参照元の[端末比較例][t-compositions]を照合し、AGYでは `compareBy` の安定IDで候補を選べます。ページ・検索・ソートが変わっても、存在する選択は維持します。元値が全件同じ項目だけを隠し、欠測値は同一とみなしません。自動の勝者判定・購入・外部価格照会は行いません。 | [比較の契約](../server/tests/rich-table-comparison.test.ts)、[比較UI](../e2e/qa-rich-table-compare.spec.ts)、[v10の操作](oss-ui-interaction-v10-ja.md) |
| フォーム：日本語入力、適用、条件分岐、明示的な送信 | **既存相当** | `text_input`、数値、選択、チェック、日付、`form`、`visibleWhen`、計算式を組み合わせられます。「確認メモ」の「適用」はローカル状態のみ更新します。thesysの[Formの例][t-gallery]にあるモデルへの再送に相当する操作は、明示的な `submit_to_chat` と確認を通す場合だけです。入力更新からモデルを呼んだり、同じフォームでACPの承認を代替したりしません。 | [RichRenderer](../web/src/components/shared-ui/RichRenderer.tsx)、[入力・適用・送信の区別](../e2e/qa-rich-workflow-layout.spec.ts)、[明示アクション](../server/tests/rich-explicit-actions.test.ts) |

## 学習・図解・計画

| 操作・状態 | 判定 | AGY-ChatUIの実装と残る差 | 実装・試験 |
| --- | --- | --- | --- |
| カルーセル：横移動、前後・位置表示、学習カードの開閉 | **移行済／近似** | 既存の横移動・スナップに操作ボタンと表示を整え、暗記カードを追加しました。クリック・タップ・キー操作で答えを開閉できます。thesysの[学習カードとクイズ][t-compositions]のカードはノードを面に配置できますが、AGYは表・裏・ヒントを平文に限定します。クイズ分岐を既存ノードで構成できますが、専用の演出や採点サービスは追加していません。 | [RichRenderer](../web/src/components/shared-ui/RichRenderer.tsx)、[RichStudyWidgets](../web/src/components/shared-ui/display/RichStudyWidgets.tsx)、[学習カードと操作](../e2e/qa-rich-study-widgets.spec.ts)、[カタログ](../e2e/rich-component-catalog.spec.ts) |
| 画像の選択・カルーセル表示、モデルの画像検索 | **既存相当／未対応** | 回答内では、既存の `media_asset` を使い、同じ会話で認可済みの画像を表示できます。別の成果物ライブラリでは保存した画像を絞り込めます。thesysの[SearchImage][t-search-image]が行う検索クエリからの外部画像取得・表示は移していません。 | [media_asset契約](../server/src/rich/rich-mcp-contract.ts)、[成果物画像ギャラリー](oss-ui-image-gallery-v14-ja.md)、[カタログ](../e2e/rich-component-catalog.spec.ts) |
| タイマー：開始・一時停止・再開・リセット・完了分岐 | **移行済／近似** | 1～86,400秒を明示操作で計測し、プリセットが変わると再初期化します。`completedBind` の宣言済み真偽値で次工程などを表示できます。thesysの[Timer($left)][t-gallery]のように残秒を外から毎秒参照する方式にはしていません。ブラウザー内の計測であり、通知・OSアラーム・AGYの実行時間制御は行いません。 | [RichStudyWidgets](../web/src/components/shared-ui/display/RichStudyWidgets.tsx)、[完了状態の安全性](../server/tests/rich-timer-completion.test.ts)、[実操作](../e2e/qa-rich-study-widgets.spec.ts) |
| SVG：状態連動の図形、選択、拡大 | **既存相当** | thesysの[スライダー連動SVG][t-gallery]と同じ用途を、許可リスト付き `svg_scene` や `node_edge_diagram` で扱います。図形・属性・参照に制約があり、外部参照や任意イベントスクリプトは実行しません。 | [SVG契約](../server/src/rich/rich-svg-contract.ts)、[SVGレンダラー](../web/src/components/shared-ui/diagram/SvgSceneRenderer.tsx)、[契約試験](../server/tests/rich-svg-contract.test.ts)、[図形と操作](../e2e/rich-widgets-and-markdown-links.spec.ts) |
| Mermaid：日本語分岐図のラベル、線、ライト／ダーク、拡大 | **移行済** | Mermaid自体は既存です。通常のコードブロックと宣言型の両方で、長い日本語ラベルが読め、分岐線が黒く塗りつぶされないようにしました。宣言型ではSVGのサニタイズを維持しています。 | [MarkdownContent](../web/src/components/MarkdownContent.tsx)、[日本語分岐と両テーマ](../e2e/qa-markdown-controls.spec.ts)、[安全性](../server/tests/rich-security-negative.test.ts) |
| 3D：点と線、視点回転・拡大／縮小、座標選択 | **近似** | AGYに追加した `plot_3d` は同じ縮尺の正投影で、有限のXYZ座標1～128点・線分256本まで。選択した元座標を表示し、明示的なタッチ回転・視点リセットに対応します。thesysの[宣言リスト][t-spec]には専用3Dノードがなく、CopilotKitの[航空機のデモ指示][c-demo]・[Three.jsの手順][c-advanced]は生成するHTML/JS、WebGL、CDNを前提にします。AGYにメッシュ・物理計算・アニメーション手順・外部モデルはありません。 | [RichPlot3D](../web/src/components/shared-ui/diagram/RichPlot3D.tsx)、[点と線の契約](../server/tests/rich-plot-3d.test.ts)、[回転と座標](../e2e/qa-rich-plot-3d.spec.ts)、[v8の操作](oss-ui-3d-v8-ja.md) |
| Planner：入力を変えて、買い物リスト・工程・時刻を更新 | **既存相当／移行済** | 参照元の[料理・旅程例][t-tools]や[人数連動Planner][c-demo]のような計算とチェックは、入力・局所状態・`computed`・`repeat`・`checklist` で組み立てられます。さらに `time_input` と `clockOffset` で開始時刻から工程をまとめて再計算し、前日・翌日と空欄を扱います。固定した同一時計上の分差であり、日時・時差変換、予約、カレンダー、リマインダーの実行は未対応です。 | [v17の操作と記法](oss-ui-clock-planner-v17-ja.md)、[式の試験](../server/tests/rich-clock-planner.test.ts)、[時刻更新と送信なし](../e2e/qa-rich-clock-planner.spec.ts) |

## 実行境界とストリーミング

| 操作・状態 | 判定 | AGY-ChatUIの実装と残る差 | 実装・試験 |
| --- | --- | --- | --- |
| HTML：回答内で任意のHTML／JavaScript・ゲームを実行 | **未対応** | thesysの[HtmlView][t-spec]と、CopilotKitの[Websandboxレンダラー][c-render]は隔離フレーム内で生成コードを実行します。CopilotKitの[CSP][c-frame]と[import map][c-imports]は指定したCDNを許可します。AGYの宣言型UIは生HTML・任意JS・外部画像・CDNを追加せず、必要な操作を列挙したノードで実現します。別機能である認可済みHTML成果物の隔離プレビューは従来どおりです。 | [Rich契約](../server/src/rich/rich-node-contract.ts)、[拒否試験](../server/tests/rich-security-negative.test.ts)、[HTML成果物の既存ビューアー](../web/src/components/ArtifactWorkspace/modules/HtmlModule.tsx) |
| MCP：既存ツールとスキル、生成UIの外部ホスト連携 | **既存相当／未対応** | AGYの組み込みMCP・スキルと既存MCP接続設定は維持します。CopilotKitの[独立MCPサーバー][c-mcp]は `assemble_document` でHTML文書を返し、対応するホストがブリッジを実装する前提です。AGYはそのサーバー、外部MCP AppsのUIランタイム、CopilotKit接続、自動許可を組み込みません。 | [組み込みMCP](../server/src/mcp/builtin-artifact-mcp.ts)、[MCPの設定API](../server/src/routes/mcp-routes.ts)、[MCPとスキルの画面](../e2e/qa-oss-catalogs.spec.ts) |
| HITL：ツールの許可・拒否、質問への回答と再同期 | **既存相当** | CopilotKitの[HITL例][c-hitl]は会議時刻を選ぶフロントエンドツールです。AGYでは既存のACP承認・elicitationを使い、提示された選択肢・順番・IDを保ちます。表示中のRichフォームや点選択が権限を回答することはありません。独自会議予約・新規の承認エンジン・バックグラウンドタスクランナーは未対応です。 | [ACPクライアント](../server/src/acp/client-manager.ts)、[承認・質問API](../server/src/routes/chat-routes.ts)、[拒否・撤回・別タブ試験](../e2e/acceptance-chat-session.spec.ts)、[ACP透過性](../server/tests/acp-transparency.test.ts) |
| ストリーミング：途中の本文、未完UI、完了、安全な復帰 | **既存相当／移行済** | AGYのACPイベントをWebSocketで受け、途中の文章を表示します。宣言型UIの未完部分はソースを見せず、認識できる一部の見出し・枠だけ先に表示できます。完了後に宣言を検証・描画し、同じ `streamKey` の縦棒／円／ドーナツ／折れ線は有効な版で同じ場所を更新し、失敗時に前の有効な描画を保ちます。[折れ線の記法と境界](oss-ui-line-stream-v23-ja.md)。thesysの[SSE処理][t-stream]やCopilotKitのHTML部分ストリームとは別方式です。すべてのAGY出力が必ず一文字ずつ届く、または全ノードが途中から操作できる、とは言えません。 | [同期Hub](../server/src/sync/hub.ts)、[宣言の分割](../shared/rich-declarative-parser.ts)、[ブラウザー検証](../web/src/components/shared-ui/RichStateStore.ts)、[モックACPのストリーム](../e2e/acceptance-rich-answer.spec.ts)、[停止・不正な版・復帰](../e2e/qa-markdown-controls.spec.ts) |

## 確認済みと未検証

- v34の [ローカル度数分布](oss-ui-histogram-v34-ja.md) とv35の [合計を維持する整数配分](oss-ui-whole-allocation-v35-ja.md) は、新しい表示エンジンを足さず、既存入力・式・図表を再利用します。変更は当該回答に限り、外部通信と送信は行いません。

- ビルド済み画面をPC ChromiumとiPhone相当のWebKitで使用し、A/B/C→Dの再配置、日本語の確認メモとローカル適用、Mermaidの両テーマ・日本語分岐を計8件で確認しました。[検証内容](oss-ui-fidelity-ja.md#追加検証)
- オフライン地図・タイマー・学習カードは専用試験を実施しました。3Dは回転・選択・座標・拡大、比較表は安定IDによる選択・差分表示、Plannerは時刻の更新・空欄と前日／翌日を、PC Chromium・iPhone相当WebKitで確認しています。[3D](oss-ui-3d-v8-ja.md)／[比較表](oss-ui-interaction-v10-ja.md)／[Planner](oss-ui-clock-planner-v17-ja.md)
- iPhone実機の時刻ピッカー、実機タッチによる長押し・選択、VoiceOver、日本語IME、Windows Docker Desktopの配備を、ブラウザー試験の結果に含めていません。
- モックACPで通信・承認・実行順の境界を確認しました。実AGYはGoogle配布情報のSHA-512と照合した `agy 1.5.32` の隔離・無通信での起動／初期化と、未認証 `session/new` が認証を求めることまでです。認証済み実AGYが各UIを生成するか、承認・MCPが実環境で完了するかは未検証です。[検証の境界](oss-ui-release-readiness-ja.md)

### v20の同一ビルドで再確認した操作

モックACPを使ったブラウザー結合試験は46件中39件が合格し、対象外の7件をスキップしました。下表のIntelligent UIはその内数で、**PC Chromium 5件、iPhone相当WebKit 5件の計10件がすべて合格**しました。

| 試験 | 両エンジンで確認した範囲 | 合格 |
| --- | --- | --- |
| [時計・Planner](../e2e/qa-rich-clock-planner.spec.ts) | 時刻入力で3工程が連動し、前日・翌日、空欄、再入力に対応。確認した操作からの外部通信、メッセージ追加、実行開始なし。 | 2/2 |
| [地図](../e2e/qa-rich-map.spec.ts) | 地点選択と座標・元インデックスへの連動、分類、拡大・縮小、キーによる移動と全地点表示。外部HTTP(S)リクエストなし。 | 2/2 |
| [3D](../e2e/qa-rich-plot-3d.spec.ts) | キーでの回転、拡大・視点リセット、元座標と選択の維持。PCではマウスドラッグも確認。外部HTTP(S)リクエストなし。 | 2/2 |
| [タイマー・学習カード](../e2e/qa-rich-study-widgets.spec.ts) | 計測・一時停止・再開、完了後の表示切替、リセット・プリセット変更、暗記カードの表裏。操作中のPOST・外部通信・メッセージ追加なし。 | 2/2 |
| [比較表](../e2e/qa-rich-table-compare.spec.ts) | ページ・検索・ソートをまたぐ安定IDでの選択、差分表示と欠測の区別、通常の行選択の維持。操作中の書き込み・外部HTTP(S)リクエストなし。 | 2/2 |

この10件には上記の縦棒・確認メモ・Mermaidの計8件や、iPhone実機・認証済み実AGYの試験は含まれません。

[thesys]: https://github.com/thesysdev/open-intelligent-ui/tree/068982d3135664386641faab7f2c31feebb1969f
[copilot]: https://github.com/CopilotKit/OpenIntelligentUI/tree/a8bb8e3df242056ce5990a52c9429bd305fa04d7
[t-map]: https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/lib/components/map/map.tsx
[t-gallery]: https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/app/gallery/programs.ts
[t-compositions]: https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/app/gallery/composition-programs.ts
[t-tools]: https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/app/gallery/tool-programs.ts
[t-spec]: https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/generated/spec.json
[t-stream]: https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/lib/chat-handler.ts
[c-router]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/agent/src/visualization_router.py
[c-table]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/app/src/components/generative-ui/table-catalog.tsx
[c-demo]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/app/src/components/demo-gallery/demo-data.ts
[c-advanced]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/agent/skills/advanced-visualization/SKILL.md
[c-render]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/app/src/components/generative-ui/open-generative-ui/renderer.tsx
[c-frame]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/app/src/components/generative-ui/open-generative-ui/frame-content.ts
[c-mcp]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/mcp/README.md
[c-hitl]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/app/src/hooks/use-generative-ui-examples.tsx
[t-search-image]: https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/lib/components/search-image.tsx
[c-imports]: https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/packages/design-system/src/index.ts
