# AGY-ChatUI：iPhone・PC・回答内 UI

ベースは [dev b49a719](https://github.com/tomo8812/AGY-ChatUI/tree/b49a719297d01668d3705bb948c8ad3e24e9fe1d) です。実際に表示を試す場合は [試用手順と入力サンプル](oss-ui-preview-ja.md) を参照してください。画面を模した別アプリではなく、既存のチャット、履歴、認証、プロジェクト、添付、回答内 UI を更新しました。

## 操作と反映範囲

| 場所 | 変更 | 実装上の境界 |
| --- | --- | --- |
| iPhone | 会話の左右16px・メッセージ間28px、白／黒背景、ガラス風のヘッダー、44pxの新規チャット操作。会話中の利用枠は右上「…」へ | CSSのぼかしと彩度を使用。ネイティブの屈折表現ではありません |
| 入力欄 | カメラ、写真ライブラリ、ファイルの選択。下書きの写真と削除、送信後の画像、長文入力の全画面編集と選択範囲の維持 | 画像は専用添付の初版、対応形式・8MiB以下のみを縮小表示。表示できない場合はファイルボタン。写真選択中に送信先が変わったときは添付しません |
| プロジェクトとツール | 下部フォルダーから検索・作成・編集。設定を閉じても検索結果とフォーカスが戻ります。スキルとMCPを名前や説明で検索。全半角・大文字小文字の差を吸収し複数語を絞り込み | 読み込み済みの一覧だけを対象とし、接続情報やスキル本文は照合しません。MCP管理は管理者のみ |
| PC | サイドバーの開閉、履歴の「…」、配色、検索ショートカット表示、上部モデルメニュー、テーマ切替、アカウントメニュー、リンクコピー | モデル選択は入力欄と同じ処理です。リンクは既存の認証付き会話を開くもので、公開URLではありません |
| 回答 | 作業履歴・ツール詳細、本文コピー、範囲選択、本文の共有前確認、Markdown保存、端末での読み上げ、高低評価 | 共有はユーザー操作後。利用可能なローカル音声がある場合のみ読み上げ。評価はこのAGY-ChatUIサーバーにだけ保存し、取り消せます。AntigravityやOpenAIへは送信しません |
| Intelligent UI | 地図、タイマー、暗記カード、3次元プロット、時刻入力を追加して宣言型ノードを56種類から61種類へ。カルーセルの操作・表示を調整 | 既存のチャート、表、フォーム、SVG、Mermaid、成果物の仕組みを利用。任意のスクリプト実行やプラグインの自動許可は追加していません |

地図は外部タイルも位置情報APIも利用しません。広域は同梱の海岸線、近距離は地点同士の位置関係を表示し、道路探索は行いません。[記法と制約](interactive-ux-adoption-ja.md)・[海岸線データの出典と再生成](oss-ui-map-data.md) も参照してください。

[iPhoneの40状態](oss-ui-ios-coverage-ja.md)、[Webの画面・操作別照合](oss-ui-web-coverage-ja.md)、[Intelligent UIの18操作](oss-ui-intelligent-coverage-ja.md) に、実装・近似・未移行を区別して記載しています。

## 参照したバージョン（指定順）

1. [bryanrg22/chatgpt-ios-ui · dc6e6a5](https://github.com/bryanrg22/chatgpt-ios-ui/tree/dc6e6a52b14a67051f6534cc674cc32ddd9cb9d1)：SwiftUI の会話・添付・プロジェクト・ボタン配置を優先。
2. [thesysdev/open-intelligent-ui · 068982d](https://github.com/thesysdev/open-intelligent-ui/tree/068982d3135664386641faab7f2c31feebb1969f)：回答内の地図、タイマー、学習カード、カルーセルの振る舞い。
3. [openclawzhangchong/chatgpt-ui · 1bcb6d6](https://github.com/openclawzhangchong/chatgpt-ui/tree/1bcb6d69d184447e0661a832f706723e1f154109)：PCの会話、履歴、進行表示とモデル選択。
4. [bg1870/chatgpt-ui-skill · 1f9f8e9](https://github.com/bg1870/chatgpt-ui-skill/tree/1f9f8e9ad430f51bdd92b1b04d685bd77d5aaf37)：配色・余白等の比較資料。対象版が異なるため実機の最新仕様とみなさず、操作性と上位参照を優先。
5. [CopilotKit/OpenIntelligentUI · a8bb8e3](https://github.com/CopilotKit/OpenIntelligentUI/tree/a8bb8e3df242056ce5990a52c9429bd305fa04d7)：表示とアクションの分離を比較。別のエージェント基盤は組み込みません。
6. [MhmmdFaizal04/chatgpt-ui-clone · 84cb457](https://github.com/MhmmdFaizal04/chatgpt-ui-clone/tree/84cb45720a5b9a4be3ce441c0d667143e188bcd0)：デスクトップでの配置、配色、履歴の比較。Next.jsへの移行は行いません。

上記は仕様と画面の比較対象です。実装ZIPには参照OSSの画面やロゴを入れず、既存のReact／TypeScript構成に実装しています。別添の比較資料には参照画面と利用許諾を併記しています。

## 適用時の注意

- フロントだけでなく、サーバーの組み込みUI記法・検証と共有スキーマも同じ版で使用してください。従来のサーバーに静的な /beta/ ファイルだけを載せても、新しい記法の案内・検証は更新されません。
- ACPの承認・起動・状態・実行順序や自動中断条件は変更していません。回答内タイマーは表示中にユーザーが開始する部品であり、バックエンドや他のタスクを操作しません。
- ChatGPT固有の双方向Voice、Codex、Sites、Work、Memory、外部ストアは追加していません。3Dは点と線のオフライン描画に限定し、任意コードを動かす3Dエンジンはありません。AGYの機能に対応しないダミーの画面や完了状態は追加していません。iPhoneの長文展開中は通常ヘッダーと下部ナビゲーションを退け、同一の入力欄を使います。「Your dot」はドロワーの「Coming soon」表示のみです。
- 会話操作はローカルのモックAGY、PC Chromium、iPhone相当WebKitで検証しました。実AGYは認証前のACP起動までを検証しています。認証後の実AGYとの結合、実機のカメラ・キーボード・セーフエリア・ネイティブ音声、全CI、実環境へのデプロイは別途確認が必要です。

## 開発者向けの再検証

Node.js 24、依存パッケージとPlaywrightのChromium・WebKitがある環境で、リポジトリのルートから実行します。

```bash
npm run typecheck
npm run build
npm --workspace=server test -- rich-map rich-declarative-parser builtin-ui-rules --maxWorkers=1
npx playwright test e2e/qa-oss-*.spec.ts e2e/qa-*-oss-fidelity.spec.ts e2e/qa-composer-controls.spec.ts e2e/qa-rich-map.spec.ts e2e/qa-rich-study-widgets.spec.ts e2e/rich-component-catalog.spec.ts --workers=1
```

## 追加検証

ビルド済みの画面をPC ChromiumとiPhone相当WebKitで確認し、次の3経路で計8件が合格しました。

- **動的な縦棒**：A=20、B=40、C=60に、回答内ボタンでD=35を追加します。4本がグラフ幅に収まり、リセットで元の3本に戻ります。
- **回答内の日本語メモ**：「確認メモ」付きのフォームで「適用」を押すと、同じ回答内の状態だけが更新されます。会話への送信は発生しません。この試験は日本語IMEでの実入力を含みません。
- **Mermaidの黒塗り防止**：通常のMermaidコードブロックと宣言型Mermaidの日本語分岐図を、ライト・ダーク両テーマで確認しました。ラベルが図形内に収まり、黒塗りで読めなくならず、分岐線は塗りつぶされません。宣言型のSVGサニタイズを緩和せずに、文字と背景のコントラストも確認しました。

実CLIは、Googleの配布情報にあるSHA-512と照合した `agy 1.5.32` のバイナリを用い、外部通信を遮断した隔離環境で検証しました。`agy acp` の初期化は成功し、未認証の `session/new` は認証が必要と応答しました。実アカウントへの認証やメッセージ送信は実施していません。

移行の境界・実際のデータ経路・端末検証に必要な条件は [移行の境界と検証手順](oss-ui-release-readiness-ja.md) を参照してください。
