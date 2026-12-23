# モバイル Intelligent UI：表示系の移行範囲（旧R2候補の検証記録）

> この文書は旧候補 2897c1ff の記録です。23件という数字は現在のPWAのKonsta対応の範囲や完了率ではありません。現在の経路は[PC・スマホPWAの処理経路](openui-render-paths.md)を参照してください。

対象は登録済みの Web OpenUI 52 種＋AGYの汎用3種。下表は表示班39種の全項目です。操作班16種（Popover、Badge、フォーム・入力・操作13種、Flashcard）は別表。上流の `intelligent-ui/src/lib/library.ts`（登録グループ）、各 `src/lib/*` のスキーマ・レンダラー、SwiftUI の `OpenUIIntelligentUI`、インストール済み Konsta 5.6.0 の React コンポーネント本体を照合しています。

| 上流名 | スマホ実装 | 保持した機能・判断根拠 |
|---|---|---|
| Col | 上流＋iOSテーマ | 既定の記事間隔と align。幅を端末に合わせても配置指定を別実装しない。 |
| Row | 上流＋iOSテーマ | gap、align、justify、wrap。Konstaにモデル指定付きの行レイアウトはない。 |
| Box | 上流＋iOSテーマ | 幅、高さ、背景、輪郭、クリップなど検証済みスタイル指定。 |
| Grid | 上流＋iOSテーマ | 指定列と minChildWidth からの狭幅列落ち。 |
| Card | Konsta Card | HTMLの section、outline/soft、padding/gap の4px刻み、子のモデル順序。 |
| Carousel | 上流＋iOSテーマ | CSS snap・横スワイプ・操作とストリームの項目順。Konstaに入力相当のカルーセルはない。 |
| Divider | 上流＋iOSテーマ | 装飾だけの区切り（`Separator`）。Konstaの見出し付き区切りに置換しない。 |
| Spacer | 上流 | Flexの空白。見えないレイアウト制約のため別DOMは作らない。 |
| Title | Konsta BlockTitle＋上流のインラインレンダー | 上流6サイズに対応するh1〜h4、同じインライン文法と安全な任意色。 |
| Text | 上流＋iOSテーマ | 複数インライン部品、リンク、行制限、字形指定。 |
| Caption | Konsta BlockFooter＋上流のインラインレンダー | 段落・インライン文法と任意の内容色。 |
| Label | 上流＋iOSテーマ | フィールドの単純ラベルを保持。関連付けが必要な入力のラベルは操作班の入力にある。 |
| Link | Konsta Link | 絶対 http(s) のみリンク化。既存のホスト側確認が開く前に作用。リンク本文・ホスト名・外向き矢印を保持。 |
| List | Konsta ListItem | Konsta Listルートは常に `ul` のため、上流契約の `ol/ul` とマーカー列を保ち各行を実Konstaに移行。番号、カスタムマーカー、タイムライン線、入れ子を保持。 |
| ListItem | 上流本文＋リスト時Konsta行 | 単独時に意味のないリストを作らず、本文のMarkdown・説明・子を上流からレンダー。 |
| Markdown | 上流＋iOSテーマ | 文法パーサー、数式、リンク、構造を再実装しない。 |
| Quote | 上流＋iOSテーマ | 引用と出典の構造・インライン文法を保持。 |
| Code | 上流＋iOSテーマ | 内容・言語・既存エンジンを保持し、幅を超える場合は局所スクロール。 |
| Math | 上流＋iOSテーマ | 数式エンジンとアクセシビリティを保持し、長い数式だけ局所スクロール。 |
| Image | AGYの認可済み画像＋iOSテーマ | 同一会話に許可された画像のみ、アスペクト比・収め方とaltを保つ。Konstaに画像レンダラーはない。 |
| Icon | Konsta Icon＋上流グリフ | 上流の名前、安全な色/サイズ、図形を保持。Konstaはアプリのグリフ辞書でなく受け口を提供するため、別の辞書は持たない。 |
| Table | Konsta Table / TableHead / TableBody / TableRow / TableCell | ヘッダーとセルの意味、列ごとの数値/通貨/パーセント整列、モデルの入れ子部品、インライン文法、ローカル横スクロールを保持。 |
| Chart | 上流＋iOSテーマ | Chart 6種類と尺度・データ・凡例・選択・タッチ処理をそのまま保持。Konstaにチャート描画エンジンはなく、上流 ThemeProvider の色値を経由して明暗パレットだけ変更。 |
| YouTube | モバイル操作をKonsta Button/Link＋上流移植時の既存認可 | 接続前通信なし、利用者の選択と閉じる操作、ID検証、既存iframe機能を保持。新しい動画サービスを追加しない。 |
| Celebration | 上流＋iOSテーマ | イベント判定と演出を保持。Konstaに同等物なし。 |
| Svg | 上流＋iOSテーマ | 画布と描画エンジンを保持。狭い幅に収める。 |
| G | 上流 | SVGグループと座標系を保持。 |
| Circle | 上流 | SVG円の指定を保持。 |
| Ellipse | 上流 | SVG楕円の指定を保持。 |
| Rect | 上流 | SVG長方形の指定を保持。 |
| Line | 上流 | SVG線の指定を保持。 |
| Path | 上流 | SVGパスの指定を保持。 |
| Polyline | 上流 | SVG折れ線の指定を保持。 |
| Polygon | 上流 | SVG多角形の指定を保持。 |
| SvgText | 上流 | SVGテキストの指定を保持。 |
| HtmlView | AGYの安全なHTMLプレビュー＋iOSテーマ | 表・開閉・安全なリンク・ローカル画像のみ。任意JS・外部埋込を有効にしない。 |
| MapView | AGYの汎用Map＋Konsta Button | MapLibre/利用できない環境の代替描画、選択・拡大・復帰・同梱地図を保つ。選択・展開・復帰等のホスト操作はKonsta。地図の内蔵描画コントロールは描画エンジンに残す。 |
| MapMarker | AGYの汎用Map＋iOSテーマ | 同じ地図のマーカー・範囲表示。外部の経路サービスなし。 |
| SearchImage | AGYの会話内画像＋Konsta ListInput | 同じ会話内だけの検索・画像選択。Konstaのフィールド内にネイティブselectを入れ、タッチと読み上げを保持。専用外部検索は足さない。 |

SwiftUI版の `Theme` はシステムフォント・モノスペース・標準の余白と半径を参照。Webでは同じネイティブコードを実行できないため、Konstaの実部品と上流OpenUIの画布を組み合わせ、色値と狭幅の制約は `.agy-openui-ios` とモバイル用 `ThemeProvider` 設定に限定。実機iOSや現行ChatGPTとの一致を検証した証拠ではありません。
