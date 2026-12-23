# Open Intelligent UI 移植台帳

## 固定した出典

| 資料 | 固定版・ライセンス | 採用 | 対象外 |
|---|---|---|---|
| [Open Intelligent UI](https://github.com/thesysdev/open-intelligent-ui/tree/068982d3135664386641faab7f2c31feebb1969f) | 068982d3、MIT | デモの可搬ライブラリと描画契約。MapMarkerの座標・絵文字・一意の表示キー・ストリーム途中を除く処理、Map選択、SearchImage・CopyToClipboardの宣言 | Next.js、AIプロバイダー、認証、プロンプト、画像検索・タイル・経路のAPI、デモ用バックエンド |
| [OpenUI](https://github.com/thesysdev/openui/tree/ddaec487191b83cdc67dfe665b518485098eaeab) | ddaec487、MIT | デモのlockどおりintelligent-ui-library 0.0.1、react-lang/lang-core 1.1.1、react-components 0.0.3。WebはZod 4.6.6を1実体に固定 | モノレポHEADの同ライブラリは0.0.6で、実行時に混在させない。SwiftUIはネイティブターゲットで、WebKit上では実行しない |
| [Konsta](https://github.com/konstaui/konsta/tree/31a0411b1420b55a02a4435dcac6226f8775d9fa) | 31a0411b、MIT、npm 5.6.0 | 実ReactのiOSテーマと回答範囲に限定した生成CSS。現行の全55種の採用・維持範囲は [モバイル対応台帳](openui-mobile-coverage.md) | PC全体の置換、グローバルなCSSリセット、実機iPhoneでの検証済みという主張 |

ライセンス全文は [licenses](licenses/) に収録。AGY・ACP・MCP SDKのZodは従来の3.25.76。Webのためにサーバーのバージョンを変えない。

## 登録・差異

- **共通基盤：** 固定版の部品52個を登録し、デモの汎用契約Map/MapMarker/SearchImageを3つ追加（計55名）。HtmlView/YouTubeは上流スキーマのまま、静的HTMLと利用者が起動する固定YouTubeプレーヤーを描画する。任意スクリプトは実行しない。元の汎用関数59個。Col/Row/Grid、表、各Chart、SVG、Markdown、フォーム、Timer等を上流のスキーマ・デザインシステム・状態管理・ストリーミングRendererで表示する。天気・株・スポーツ等の専用部品は新設しない。
- **入力：** 上流Input/TextArea・Field・フォーム検証/名前フックを使用。自由編集は4096 UTF-16コード単位を超えると、その操作全体を拒否し、前の値を維持する。数字欄は文字列から数値に変換する前に検査。PC↔モバイルの切り替えは同じストアのまま、見せ方を切り替える。
- **外部データ：** MapはNatural Earth 1:110mのオフライン陸地と地点・分類・直線を描く。通常描画は上流MapLibreコード（6.14.0、BSD）を使用し、同梱GeoJSONのみを描画する。GPU描画不可時は同じ地形と地点をSVGで表示する。地点座標・タイル・道路情報は外部に要求しない。SearchImageは同じ会話内の認可画像をファイル名で検索し、候補を選択できる。Imageはホストが許可した資源に限定し、モデルから渡されたURLを勝手に読み込まない。Query/Mutationのデモプロバイダーは接続しない。
- **操作：** CopyToClipboardはタイプ・テキストをホストに通知するだけ。レンダラーはクリップボードに書かない。モデルの指示だけで通信・会話送信・外部ウィンドウを起動しない。開発時の上流InspectorがCDNへ接続する経路も抑止した。
- **限界：** 未信頼の回答は検証済みのコスト範囲のみ自動表示。上流のRange単体には10000件上限があるが、Bucketの期間補完や式全体を合算した包括的上限はない。下表は初回の独立レンダラーの検証記録で、現行版やすべての実メッセージの描画を保証しない。

## 初回独立移植の上流ギャラリー45例（当時の記録）

以下は初回の凍結版のみ。HTML／動画が固定案内だった時点の結果で、現在の静的HTML表示・動画接続確認、会話内画像検索、モバイルKonstaの検証結果には数えません。

gallery.tsxの内訳はComponents 19・Composition 4・Working tools 18・Prompt examples 4。ライセンスされた固定入力を変えず、独立テストで1例ずつChromiumとiPhone相当WebKitにマウントした。外部ネットワークとAGY APIを遮断し、JS例外、要求、診断、SVG等を記録。写真やQuery実データは取得していない。画面表示は各例の全操作・全ピクセルの一致を示さない。

| 部門 | 上流ID | Chromium／WebKit | 制約 |
|---|---|---|---|
| Components | answer | 両方：描画、診断なし | 検索語のみ |
| Components | text | 両方：描画、診断なし | 独自の外部処理なし |
| Components | lists | 両方：描画、診断なし | 独自の外部処理なし |
| Components | buttons | 両方：描画、診断なし | 自動送信なし／自動移動なし |
| Components | layout | 両方：描画、診断なし | 独自の外部処理なし |
| Components | gdp | 両方：描画、診断なし | 独自の外部処理なし |
| Components | segmented | 両方：描画、診断なし | 独自の外部処理なし |
| Components | checklist | 両方：描画、診断なし | 独自の外部処理なし |
| Components | pressable | 両方：描画、診断なし | 独自の外部処理なし |
| Components | inputs | 両方：描画、診断なし | 自動送信なし |
| Components | svg | 両方：描画、診断なし | 独自の外部処理なし |
| Components | chart | 両方：描画、診断なし | 独自の外部処理なし |
| Components | table | 両方：描画、診断なし | 独自の外部処理なし |
| Components | images | 両方：描画、診断なし | 検索語のみ／未許可画像は未取得 |
| Components | map | 両方：描画、診断なし | オフライン座標図 |
| Components | html | 両方：固定案内のみ（埋め込み非実行） | HTML/JS非実行 |
| Components | timer | 両方：描画、診断なし | 独自の外部処理なし |
| Components | heatmap | 両方：描画、診断なし | 独自の外部処理なし |
| Components | icons | 両方：描画、診断なし（SVG各9個） | 独自の外部処理なし |
| Composition | web-analytics | 両方：描画、診断なし | 独自の外部処理なし |
| Composition | compare-phones | 両方：描画、診断なし | 検索語のみ |
| Composition | flashcards | 両方：描画、診断なし | 独自の外部処理なし |
| Composition | primitives | 両方：固定案内のみ（埋め込み非実行） | 検索語のみ／動画埋め込み非実行 |
| Working tools | recipe | 両方：描画、診断なし | 検索語のみ／コピーは要求イベントのみ |
| Working tools | bill | 両方：描画、診断なし | コピーは要求イベントのみ |
| Working tools | monty | 両方：描画、診断なし | 独自の外部処理なし |
| Working tools | savings | 両方：描画、診断なし | 独自の外部処理なし |
| Working tools | gdp-explained | 両方：描画、診断なし | 独自の外部処理なし |
| Working tools | clt | 両方：描画、診断なし | 独自の外部処理なし |
| Working tools | bicycle | 両方：描画、診断なし | 検索語のみ |
| Working tools | bike-repair | 両方：描画、診断なし | 検索語のみ |
| Working tools | route | 両方：描画、診断なし | 検索語のみ／オフライン座標図／自動送信なし／自動移動なし |
| Working tools | roadtrip | 両方：描画、診断なし | 検索語のみ／オフライン座標図／自動送信なし |
| Working tools | room | 両方：描画、診断なし | 独自の外部処理なし |
| Working tools | origami | 両方：描画、診断なし | 独自の外部処理なし |
| Working tools | garden | 両方：描画、診断なし | 独自の外部処理なし |
| Working tools | wardrobe | 両方：描画、診断なし | 検索語のみ |
| Working tools | drones | 両方：描画、診断なし | 検索語のみ／自動送信なし |
| Working tools | game | 両方：固定案内のみ（埋め込み非実行） | HTML/JS非実行 |
| Working tools | dash-sales | 両方：描画、診断なし | デモQuery未接続 |
| Working tools | dash-support | 両方：描画、診断なし | デモQuery未接続 |
| Prompt examples | example-list | 両方：描画、診断なし | コピーは要求イベントのみ |
| Prompt examples | example-trip | 両方：描画、診断なし | 検索語のみ／自動送信なし |
| Prompt examples | example-dashboard | 両方：描画、診断なし | デモQuery未接続 |
| Prompt examples | example-steps | 両方：描画、診断なし | 独自の外部処理なし |

全90マウントの内訳は、通常描画42例×2、埋め込み非実行の固定案内を含む部分表示3例×2。固定案内はHTML実行や動画再生の合格とは数えない。90件すべてで未知部品の診断、JS例外、外向き・AGY API要求、iframe生成は0。

追加で、段階表示→確定、カウンター0→1、明暗切替、デスクトップ↔モバイル切替時の状態維持、マーカー選択／カテゴリ、自由入力の境界・模擬IME、コピーイベント（明示ボタン押下で1件、実クリップボード書き込み0）、HTMLと動画の固定案内を含む混在回答で、前後のテキストを保ち、HTML・入力title・URLをDOMに搬送せずiframe等を持たないことを別の試験で検証した。実iPhoneとChatGPT本体の同一回答比較は、この試験の対象外。

独立試験の入口：ルートで OPENUI_TELEMETRY_DISABLED=1 npm ci、npx playwright install chromium webkit、npx playwright test -c web/openui-tests/playwright.config.ts。手動は npm run dev:web → /openui-proof.html。ギャラリー45例は製品に同梱しない。
