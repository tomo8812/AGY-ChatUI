# 既存の宣言型回答（V1）: スマートフォンでの表示対応

同じV1形式で新しく受信した回答と、以前の保存回答の再表示は、同じ56登録の表示関数を使います。表は**各種類の実装**です。すべてがKonsta製のデータ処理という意味ではありません。PCは既存の表示部品を選択し、両者の計算・出力原文・明示的なアクションは共通です。

| V1種類 | 表示関数 | スマホの実装 | 維持した点・理由 |
|---|---|---|---|
| `stack` | `viewStack` | OpenUI レイアウト＋iOSテーマ | 回答が指定した列数・重み・方向・余白・スクロール軸を維持。固定のKonstaリストには置換しない。 |
| `grid` | `viewGrid` | OpenUI レイアウト＋iOSテーマ | 回答が指定した列数・重み・方向・余白・スクロール軸を維持。固定のKonstaリストには置換しない。 |
| `columns` | `viewColumns` | OpenUI レイアウト＋iOSテーマ | 回答が指定した列数・重み・方向・余白・スクロール軸を維持。固定のKonstaリストには置換しない。 |
| `container` | `viewContainer` | Konsta Card | 子・見出し操作・フッターを追加の独立レンダラーなしで描画。 |
| `card` | `viewContainer` | Konsta Card | 子・見出し操作・フッターを追加の独立レンダラーなしで描画。 |
| `responsive_box` | `viewResponsiveBox` | OpenUI レイアウト＋iOSテーマ | 回答が指定した列数・重み・方向・余白・スクロール軸を維持。固定のKonstaリストには置換しない。 |
| `scroll_area` | `viewScrollArea` | OpenUI レイアウト＋iOSテーマ | 回答が指定した列数・重み・方向・余白・スクロール軸を維持。固定のKonstaリストには置換しない。 |
| `carousel` | `viewCarousel` | Konsta Button＋既存スクロール | 可変幅、スクロールスナップ、RTL以外の既存方向/ページ・キーボード操作。専用のKonstaカルーセルなし。 |
| `divider` | `viewDivider` | OpenUI Separator＋iOSテーマ | 縦横両方向・ラベル・セマンティクスを保存。 |
| `spacer` | `viewSpacer` | OpenUI レイアウト＋iOSテーマ | 回答が指定した列数・重み・方向・余白・スクロール軸を維持。固定のKonstaリストには置換しない。 |
| `text` | `viewText` | OpenUI テキスト＋iOSテーマ | 文字通りの内容・引用・太字・等幅・色・揃えを維持。Markdownとして再解釈しない。 |
| `caption` | `viewText` | OpenUI テキスト＋iOSテーマ | 文字通りの内容・引用・太字・等幅・色・揃えを維持。Markdownとして再解釈しない。 |
| `note` | `viewText` | OpenUI テキスト＋iOSテーマ | 文字通りの内容・引用・太字・等幅・色・揃えを維持。Markdownとして再解釈しない。 |
| `quote` | `viewText` | OpenUI テキスト＋iOSテーマ | 文字通りの内容・引用・太字・等幅・色・揃えを維持。Markdownとして再解釈しない。 |
| `emphasis` | `viewText` | OpenUI テキスト＋iOSテーマ | 文字通りの内容・引用・太字・等幅・色・揃えを維持。Markdownとして再解釈しない。 |
| `heading` | `viewHeading` | Konsta BlockTitle | 元の指定レベルの h1–h4、色・内容を維持。 |
| `markdown` | `viewMarkdown` | 既存Markdown＋iOSテーマ | 構文・生テキスト転送、数式等の既存描画と予算は変更しない。 |
| `icon` | `viewIcon` | Konsta Icon＋既存の許可アイコン | AGYのアイコン名、サイズ、装飾フラグと代替名を維持。 |
| `badge` | `viewBadge` | Konsta Badge | 任意テキスト・ドット・意味色を維持。 |
| `status` | `viewBadge` | Konsta Badge | 任意テキスト・ドット・意味色を維持。 |
| `stat` | `viewStat` | 汎用の数値表示＋iOSテーマ | 値・単位・欠損理由・変化・出典を保持。外部情報源は追加しない。 |
| `kpi_card` | `viewStat` | Konsta Card＋汎用の数値表示 | 数値はモデルの値のまま。特定分野のKPI/サービスではない。 |
| `progress` | `viewProgress` | Konsta Progressbar | 上限に対する割合とアクセシブルな現在値・単位・ラベル。 |
| `list` | `viewList` | Konsta ListItem＋ネイティブ順序付き/なしリスト | モデルの順序とメタデータを保持。 |
| `checklist` | `viewList` | Konsta ListItem／Checkbox | 読み取り専用の状態表示と、bindのある編集式チェックリストを区別。 |
| `steps` | `viewList` | Konsta ListItem＋ネイティブ順序付き/なしリスト | モデルの順序とメタデータを保持。 |
| `timeline` | `viewList` | Konsta ListItem＋ネイティブ順序付き/なしリスト | モデルの順序とメタデータを保持。 |
| `data_table` | `viewDataTable` | Konsta Table/Head/Body/Row/Cell、Button、Badge | 検索、日付/数字のソート、ページ、元行選択、仮想スクロールは共通。 |
| `source_attribution` | `viewSourceAttribution` | Konsta Link＋出典メタデータ | 元URLを保持し、追加通信・自動ナビゲーションは行わない。 |
| `mermaid` | `viewMermaid` | 既存専用図形エンジン＋iOSテーマ/ズーム | 任意のモデル指定、図形・グラフと相互作用を保持。Konstaには図形エンジンなし。 |
| `svg_scene` | `viewSvgScene` | 既存専用図形エンジン＋iOSテーマ/ズーム | 任意のモデル指定、図形・グラフと相互作用を保持。Konstaには図形エンジンなし。 |
| `node_edge_diagram` | `viewNodeEdgeDiagram` | 既存専用図形エンジン＋iOSテーマ/ズーム | 任意のモデル指定、図形・グラフと相互作用を保持。Konstaには図形エンジンなし。 |
| `chart` | `viewChart` | 既存の可視化＋Konsta Button | マーク・ラベル・軸・選択・キーボード読み出しを保持。Konstaにグラフエンジンなし。 |
| `button` | `viewButton` | Konsta Button | 既存アクション/承認、無効状態、トリガーフォーカスを維持。 |
| `clickable` | `viewClickable` | 既存汎用クリック領域＋iOSテーマ | 入れ子操作を二重実行しないキーボード対応の領域。 |
| `selectable_card` | `viewClickable` | Konsta Card | 入れ子の独立操作、aria-pressedと親イベント契約を維持。 |
| `text_input` | `viewTextInput` | Konsta ListInput | 対応するネイティブ要素で、元のbind、上限・日付範囲・型/ラベルを保持。 |
| `textarea` | `viewTextInput` | Konsta ListInput | 対応するネイティブ要素で、元のbind、上限・日付範囲・型/ラベルを保持。 |
| `date_input` | `viewTextInput` | Konsta ListInput | 対応するネイティブ要素で、元のbind、上限・日付範囲・型/ラベルを保持。 |
| `number_input` | `viewNumberInput` | Konsta Button＋数値エディタ | IME、全角・小数・途中の負号、適用前の原稿、実値の範囲を保持。汎用Stepperの値に丸めない。 |
| `slider` | `viewNumberInput` | Konsta Range＋必要時の正確入力 | 選択可能なつまみの位置と実値の違いを保持。 |
| `checkbox` | `viewCheckbox` | Konsta Checkbox／Toggle | 元のbindと単一のネイティブ入力、スクリーンリーダー用の名前を保持。 |
| `toggle` | `viewCheckbox` | Konsta Checkbox／Toggle | 元のbindと単一のネイティブ入力、スクリーンリーダー用の名前を保持。 |
| `radio_group` | `viewRadioGroup` | Konsta Radio／Segmented/SegmentedButton | 値の型・無効な選択肢・キーボード操作/グループを保持。 |
| `select` | `viewRadioGroup` | Konsta ListInput | 対応するネイティブ要素で、元のbind、上限・日付範囲・型/ラベルを保持。 |
| `segmented` | `viewRadioGroup` | Konsta Radio／Segmented/SegmentedButton | 値の型・無効な選択肢・キーボード操作/グループを保持。 |
| `tabs` | `viewTabs` | Konsta Segmented/SegmentedButton | tab/tablist/tabpanel、ロービングフォーカス、非選択フォームの無効化と子の保持。 |
| `collapsible` | `viewCollapsible` | Konsta Button＋開閉領域 | 開閉とフォーカス、非表示の入力・子を維持。 |
| `popover` | `viewPopover` | Konsta Card＋既存配置/操作 | スクロール枠をまたがない配置、タップ・キーボード・フォーカス復帰、aria-describedbyを保持。 |
| `tooltip` | `viewPopover` | Konsta Card＋既存配置/操作 | スクロール枠をまたがない配置、タップ・キーボード・フォーカス復帰、aria-describedbyを保持。 |
| `form` | `viewForm` | Konsta Button＋ネイティブform | 入れ子・IME・手動検証・確認付きアクションを維持。 |
| `editable_draft` | `viewEditableDraft` | Konsta ListInput・Button／既存コードエディタ | コード用は既存コードエディタ。Markdown・テキストは下書きや明示保存を保持。 |
| `code_block` | `viewCodeBlock` | 既存の専用レンダラー＋iOSテーマ | コードの正確さ・差分/コピー・数式の意味を維持。Konstaにパーサーなし。 |
| `diff_block` | `viewDiffBlock` | 既存の専用レンダラー＋iOSテーマ | コードの正確さ・差分/コピー・数式の意味を維持。Konstaにパーサーなし。 |
| `math_block` | `viewMathBlock` | 既存の専用レンダラー＋iOSテーマ | コードの正確さ・差分/コピー・数式の意味を維持。Konstaにパーサーなし。 |
| `media_asset` | `viewMediaAsset` | ネイティブ画像/映像/音声・SVG＋Konsta Button | 認可済み添付、音声操作・ファイルを開く明示アクションを保持。 |

## 実動作を確認する入口

- `e2e/openui-v1-catalog-entry.spec.ts`: 56種すべてを含む保存済みの回答からログイン後に表示・再読込、範囲/数値、選択肢、タブ、開閉、グラフの値、図のズーム、承認の取消、DB内の元テキスト、意図しない送信・新規添付・外部通信の有無。
- `e2e/qa-rich-control-appearance.spec.ts`: タッチ領域、長い日本語ラベル、スイッチ、タブ・選択肢へのキーボード操作。
- `e2e/qa-rich-range-consistency.spec.ts`: つまみの選択できる値とバインドされた値の違い、正確入力、フォームの確定。
- 各ケースの初期表示と、すべての組み合わせ・実機VoiceOverの検証は同義ではありません。実行環境と試験の結果は対象ビルドの検証記録で区別します。
