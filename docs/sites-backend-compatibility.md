# 現行 Sites フロントと R4 バックエンド

この候補の検証対象は、Sites v16（1f5272f98ed813504275edfe4ff9e60f0337e3d9）の画面と、AGY R4（tree a06d8a797fbb7187e2449fccc5bcdca51ed61b29）のサーバーです。R4のWebビルドでSitesの画面を置き換える変更ではありません。

- **連投・停止:** 利用者行・回答の予約行・対応するrunが1つの受付時刻を共有します。同じチャットで時刻が重なるときだけ、直前の受付より1ミリ秒先にして新しいターンを区別します。履歴・検索結果・詳細・同期スナップショットで記録時刻が同じときはSQLiteの記録順で決めます。これにより、後続ターンに古い停止表示を残したり、先行ターンで新しい停止表示を消したりしません。実行中は従来どおり待機中より優先します。データ移行、実行の打ち切り、モデル入力／出力の書き換えは行いません。
- **画面の更新:** 外部の `WEB_DIST_DIR` は、同じ名前のJS/CSSが書き換わるSitesの配信方式を想定し、`/assets/` の再利用時にサーバーへ確認します（未変更304、変更200）。同梱版 `web/dist` の長期キャッシュは従来どおりです。旧版の長期キャッシュが既に残ったプロファイルでは、一度キャッシュを無視して再読み込みするか、新しいプロファイルで確認してください。
- **プロジェクト・設定:** タイトルと指示、ファイル／テキスト資料、モデル・推論設定は既存の実APIを使います。架空のモデルや別名、デモ用の無認証APIは追加していません。

## ローカルで動かす（作業場ZIP）

Sitesプロジェクトのルートで既存の `docs/manual-preview.md` の手順を使います。実AGY不要。依存インストール・ビルドはNode 24とnpm、画面抽出はPython 3が必要です。空のデータディレクトリで実施してください。

```sh
PREVIEW="$(mktemp -d)"
python3 tools/prepare-mock-preview.py --repo agy --output "$PREVIEW/web"
(cd agy && npm ci && npm --workspace=server run build)
(cd agy && AGY_MODE=mock HOST=127.0.0.1 PORT=4191 \
  DATA_ROOT="$PREVIEW/data" DB_PATH="$PREVIEW/data/mock.sqlite" \
  WEB_DIST_DIR="$PREVIEW/web" INSTALL_DOC_RUNTIME=off \
  node server/dist/index.js)
```

http://127.0.0.1:4191/ を開き、検証用ユーザーで登録し、模擬ACPでログインします。実アカウントや本番DBは使いません。別ビルドへの更新通知を試す場合、静的資産の同一URL上書きだけでは従来の既定buildIdは必ずしも変わりません。既存設定 `AGY_BUILD_ID` にフロントとバック両方の版を識別できる値を明示し、画面変更時にも更新してください。この作業はSitesの公開やGitHub pushを行いません。

## 実 agy acp の接続確認

Windows の Antigravity CLI 1.6.2／1.6.3 で ACP v1 の標準入出力を確認しました。プロジェクト指示と内蔵 MCP の検証には、バックエンド同梱の ACP SDK 2.7.0 を使用しました。モデルへの入力は、1行の応答、使い捨てファイルの操作、単一の子への委任に絞り、`thought_level=low` を使いました。

| 接続経路 | 実測した内容 |
| --- | --- |
| 初期化・プロジェクト指示 | `initialize` で `agentCapabilities._meta.antigravity.systemPrompt.append` を取得。新規セッションに `_meta.antigravity.systemPrompt.append` を文字列で渡すと、`Check.` への応答が指示どおり `ACP_OK` になった。復元時は指示を再送しない。 |
| 設定・セッションの停止と再接続 | `session/set_config_option` で `thought_level=low`。停止通知 `session/cancel` に `stopReason=cancelled`。終了済みのセッションIDで `session/load` と `session/resume` が成功し、`load` は過去の会話を再送した。 |
| ツール・添付 | `read_file` の完了、`write_file` の承認待ち・完了・失敗、作成時の `diff` を確認。Windowsでは操作前に `C:\work\...`、完了時に `/C:/work/...` が届いた。空白、`#`、`%` を含むファイルは、エンコードした `file:` URI の `resource_link` で読み取れた。 |
| 承認・質問 | `session/request_permission` の `allow_once` で一時ファイルを作成し、`reject_once` では作成されなかった。`ask_question` は `elicitation/create` として届き、`action=decline` で続行した。 |
| サブエージェント | 単一の `invoke_subagent` は `rawInput` 直下に `Prompt`、`Role`、`TypeName` を載せた。子への短い委任の結果 `CHILD_OK` は親の応答に届いた。再測定でも同じ `toolCallId` で `in_progress` → `completed` が届き、親が `end_turn` で終了した。この実行では子セッションIDや `subagent_update` が届かず、独立した子の状態・発話は実測できなかった。 |
| 内蔵 MCP | 統合デモ同梱の内蔵MCPクラスを localhost に置き、専用のテストデータだけを返すようにした。CLI は `server/discover` の後に MCP `2025-11-25` で初期化し、16ツールを列挙した。`call_mcp_tool` の `ServerName`、`ToolName`、`Arguments` とネイティブ承認を経て `artifact_list` を1回実行できた。 |

チャットサーバーの HTTP・WebSocket、外部 MCP、内蔵 MCP の変更系ツールは今回の実機確認の対象外です。

MCP の承認ルールは Windows の `agy acp` 1.6.3 と、一時プロファイルの `settings.json` で確認しました。localhost の読み取り専用ツールは、完全一致の `permissions.allow` だけを設定すると ACP 承認要求なしで1回実行されました。ルールなしと同じルールを `ask` にも追加した場合は承認要求が届き、`deny` にも追加した場合は承認要求なしで拒否されました。この結果に基づき、ChatUI の MCP 自動承認の互換処理を削除し、承認ルールの判断を `agy acp` に任せています。

## 回帰テスト

```sh
# AGYソースのルート（全体作業場では agy/）
npm ci
npm run typecheck
npm run build
(cd server && ../node_modules/.bin/vitest run tests/external-frontend-assets.test.ts \
  tests/site-project-settings-contract.test.ts tests/sites-followup-contract.test.ts)
```

追加テストでは、外部フロント配信、通常・連続送信、同一ID再試行、生成中／待機中の停止、原文の整合、WebSocket再接続、プロジェクト資料・設定の永続化を確認します。実ACPではなく同梱mock ACPを使います。GitHub全CIや実端末の表示確認の代わりになるテストではありません。


### ツールと子セッションの表示

`tool-events.ts` は親と子のツール通知を同じ規則で反映します。ツールの状態が未通知なら表示用の値は `unknown` です。子の状態は独立して保持し、SDK の定義に従って省略時は維持、`null` でクリア、新しいスナップショットで置換します。対応するツールIDが未通知の子には個別の表示行を使います。後から明示的な対応が届く場合や複数の子がいる場合は、テストデータで検証しました。
