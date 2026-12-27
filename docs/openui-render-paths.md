# AGYのOpenUI処理経路：PCとスマホPWA

PCとスマホPWAは同じ解析器・状態・共通Web登録とReact描画を利用する。画面幅に応じたレスポンシブスタイルを共有し、iOS固有Konstaはチャット外枠や設定の一部に限定する。旧回答内Konsta専用経路は削除済み。

```text
AGY/ACP：agent_message_chunk → サーバー → WebSocket → 生成中の回答
AGY履歴：SQLiteの保存原文 → 履歴API → 保存済みの回答
                                                 │
                                  ChatView → MarkdownContent
                  ┌──────────────────────────────┴───────────────────────────┐
             装飾タグ → component-tags.js         以前の <ui> 形式
                  ↓                                                       ↓
   answerEntry → NativeOpenUiAnswer                       rich-declarative-parser
   （入力境界、ストリーム中の確定部分）                     → V1DocumentSurface
                  │                                      （旧形式→表示登録）
                  └──────────────────────────────┬───────────────────────────┘
                                           OpenUiSurface
                                                 ↓
             @openuidev/lang-core：構文解析・式／参照・ストリーミング
             @openuidev/react-lang Renderer：ストア・状態・フォーム・アクション
                                                 ↓
                       共通登録／スキーマ（catalog）
                                     ↓
                    上流Web React + SDK + AGY共通view
                                     ↓
                      PC / PWA 共通DOM・SVG・Canvas
                      viewportに応じた同一CSS/操作
```

**入力と副作用。** 二つの端末とも同じTSの解析器とReactの状態を使う。値の変更・再描画にはモデルの呼び出しは不要。ホスト操作は確定後の `onAction → NativeOpenUiAnswer.stageAction → ユーザー確認` を通す。URL、画像認可、外部動画の同意は両端末ともAGYの境界を通る。HTMLの任意スクリプト実行、会話外の画像読み込み、固有ドメインの自動連携は追加しない。PWAの操作ボタン・選択・表示状態をモデルの文章に書き戻さない。「NativeOpenUiAnswer」は装飾タグから変換済みの内部表現を表示する。

**原典と対象外。** Swift側の [IntelligentUI.swift](https://github.com/thesysdev/openui/blob/ddaec487191b83cdc67dfe665b518485098eaeab/packages/libraries/intelligent-ui-swift/Sources/OpenUIIntelligentUI/IntelligentUI.swift) は6グループ50部品。WebにはさらにHtmlViewとYouTubeがあり、AGYの指定汎用拡張はMap、MapMarker、SearchImage。これら5件はSwift移植物ではない。MapMarkerは単独の画面を出さず、Mapのピンと選択リストを構成する。描画・操作はWeb原本の共通部品と現役の専用描画中核を使う。旧Swift/Konsta描画比較は歴史資料で、現在の回答rendererではない。PCとPWAで同じ入力を処理できることと、実機上のSafari・ホーム画面・触感が同じことは別の検証である。

**ソースの入口。** `server/src/acp/client-manager.ts`、`web/src/components/{ChatView,MarkdownContent}.tsx`、`shared/rich-declarative-parser.ts`、`web/src/components/shared-ui/V1DocumentSurface.tsx`。新形式と表示の接続は `web/src/components/openui/{answerEntry,NativeOpenUiAnswer,OpenUiSurface,catalog}.tsx`。

## テキスト出力モデルへの指示例

通常の Markdown 本文に装飾タグを直接書きます。タグと属性名は `shared/component-props.js` で定義しています。子要素は入れ子にでき、属性は引用符で囲みます。

```text
展示会をご案内します。

<card variant="soft">
  <title>午前のコース</title>
  <row align="center">
    <badge color="success">受付中</badge>
    <text>入口から出発します。</text>
  </row>
</card>

午後は <badge color="warning">残りわずか</badge> です。
```

コードスパン、コードブロック、ユーザーの発言では装飾タグをそのまま表示します。旧 OpenUI Lang も履歴に原文のまま残ります。受信中のタグは開始タグが揃ったところから順次描画します。

## テストで使う入口

ブラウザーの受け入れテストでは、保存した回答と ACP のストリームを通常のチャット画面で開きます。表示、再読み込み、自動送信なし・明示押下の直接送信、旧形式の外部操作確認を確認します。レンダラー内部の式、状態の上限、保存済みのローカル応答の再生は、テスト専用のコンポーネント入口に固定データを渡して検証します。
