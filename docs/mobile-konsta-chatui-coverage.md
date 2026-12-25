# スマホChatUI：操作別の移行・保持範囲

対象：本体のチャットUI。PCは同じ要素・ラベル・既存ハンドラーを返す分岐です。これはコードの照合表であり、あらゆる入力の実機試験を完了したという表ではありません。

|実装箇所|画面／主要操作|iOSテーマの実部品|保持した挙動・除外根拠|
|---|---|---|---|
|AuthScreen|初回管理者登録・ログイン・公開登録|Segmented/SegmentedButton, Button, ListInput|ラベルとネイティブのusername/current-password/new-password、required、submitを保持。|
|AgyOnboarding|公式接続／OAuth・APIキー|Segmented, Button, ListInput, Link|公式URLをhrefへそのまま渡す。開くだけでは送信しない。既存のコード入力/ログを残す。|
|HeaderBar / ContextUsageIndicator / QuotaPopover|ホーム・会話ヘッダー・サイドバー起動・利用枠／本人確認|Page, Navbar, Button, Glass, Card, Progressbar, Link, ListInput|カウントのSVGはサーバーの残量をそのまま表示。クリップボード失敗時もreadonlyのURLを使う。|
|Sidebar / MobileSidebarActions|履歴・プロジェクトの一覧／新規・名称変更・設定・削除|ListItem, Button, Actions, ActionsGroup, ActionsLabel, ActionsButton|通常タップは移動。長押しと Shift+F10/編集モードは同じメニュー。スクロール、追加の指、キャンセルと削除確認を分離。独自音・振動なし。|
|Sidebar.HistorySearchDialog|履歴検索・日本語IME・検索結果・再試行|Sheet, ListItem, Button|native dialogと実searchbox、読み上げ用status、選択日時、スニペット・強調を維持。|
|ChatView / EffortBar|メッセージ・ツール状態・承認／質問・添付・コピー・再試行・入力欄・モデル/思考力|Button, Glass, Toolbar, Preloader, Sheet|モデル出力・question値・承認ハンドラーをそのまま使用。コード本文はKonstaのUIラベルにしない。IME入力・選択範囲、添付chooserは元のネイティブ要素。|
|MarkdownContent / UnifiedViewerZoomShell|Markdownのコピー・Mermaid操作・共通ビューアズーム|Button|インラインのファイルリンクは行高やテキストの選択を壊さないようそのまま。文書/図の座標、canvas、SVG、ズーム入力は独自のボタン外観を当てない。|
|SettingsModal / SettingsCatalog|設定の項目、一般、通知、ユーザー・アカウント|Sheet, Navbar, List, ListItem, Button, ListInput, Toggle, Glass|外観/モードは実selectと端末本来のpicker、変更時だけ保存。標準スイッチと明示的なID/ラベルを維持。|
|ProjectModal|作成・設定・ファイル、操作の確認|Sheet, Segmented, ListInput, Button|名称・説明等の入力・アップロード・保存のハンドラーを維持。|
|SkillsModal / McpModal|カタログ・設定、スキルの編集/添付、MCP接続・認証・高度なオプション|List, ListItem, Toggle, Segmented, Button, Glass, ListInput, Link|コード/JSON/複数行、資格情報、select、ファイル入力、readOnly等は元のnative要素。|
|shared-ui/document, layout, pin|資料閲覧、位置指定／直接編集のレスポンシブツールバー・ピン対象|Button|PDF連続ページ、プレビューの座標・キャンバス、エディター、表の直接操作はビュー機能として保持。通常閲覧の形式別ナビゲーションは廃止。|
|App / ModalDialog|更新・復元・エラー、共通ダイアログ|Button, Link, Sheet|積極的なナビゲーション/解除等の追加なし。ネイティブdialogがフォーカスとEscを所有。|
|ArtifactWorkspace/以下|アーティファクト本体と形式別の個別操作|別担当による統合|この表を個別形式の実動作証明としない。|
|openui/、shared-ui/V1DocumentSurface・表示部品|現行・保存形式のIntelligent UI|別担当による統合|旧形式・新規形式の各エントリーの動作は他担当の証跡で確認。|

## 観察方法

- TypeScriptの構文木からネイティブbuttonを抽出し、PC専用分岐・座標ヒット領域・共有ビュー操作を区別した。スマホの適合箇所のみ、入口側の実Konstaコンポーネントに切替。既存PCの分岐を「未移行」とは数えていない。
- 実際に使われるモデル選択はEffortBarのSheet。旧ModelSelector.tsxは本体・テスト・ビルド・動的import・ベータソースに参照がなく撤去した。対応するmodel-trigger／model-popover／model-option／model-sheet-handle専用CSSとmodelSheetUpも撤去。modelPopInはコンポーザーのカタログで使用するため保持した。
- 履歴・アカウントのE2Eはブラウザ上のボタン/キーボード操作、DB・API・表示結果を照合。長押しの保持・取消はWebKitのPointerEventと実tapを併用しており、iPhone実機の触覚・音量設定の測定ではない。
- フォルダ単位の画面全体・各パネルは上表で追跡。スクリーンショットのみで入力/保存を合格にはしない。実行件数と結果は final-e2e.log、それぞれのケース名で確認。

## 検査結果
長押し・履歴・設定・認証・利用枠：31合格、PC非対象1、失敗0。コンパクト承認・質問の選択/順序・入力ドラフト保持：6合格、対象外4、失敗0。専用ログに各ケース名を掲載。
孤立したModelSelector撤去後のビルド・Web型検査は成功。表示/操作のモック検査24合格・対象外2。ただし旧候補のEffortBarには過去のカタログ名の推測処理が残るため、この結果を実ACPの返却検証には数えない。監査時に確定したモデル名限定パッチの未統合を別途統括へ通知した。

### アーティファクトで共用する操作と、文書・図を表示する部分の区別

- ワークスペースの見出し／モード選択／編集依頼／履歴／競合解決／適用前の比較／保存／復元／ダウンロードは、スマホでは Konsta のボタン、セグメント、ポップオーバー、カード、フォームに接続します。PCの操作と保存API、認可手順は変えていません。
- 文書・表・スライド・メディア・プレビュー内の操作コマンドも同じ操作部品を使います。PPTXの形状やサイズ変更ハンドル、XLSXのセル座標、PDFの連続ページのスクロール、画像・SVG・音声・動画の座標／再生エンジンなどは、ボタンに置換せず元の直接操作を維持します。
- 表示データやモデル回答をスマホ用に書き換えません。テスト端末は実iPhoneでなくWebKitのiPhone相当設定です。
