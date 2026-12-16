# Windows Docker Desktopでの受入手順（実機未実施）

このリポジトリには Dockerfile／Compose 定義はありません。[README](../README.md) の配備手順は Ubuntu／systemd 用で、[試用ガイド](oss-ui-preview-ja.md) は WSL2 でのモック起動用です。Windowsで既に使っている Compose は未確認です。以下は、既存環境に触れずソースZIPを別のコンテナで試す手順案です。

## 用意するもの

- 既に利用できる Docker Desktop（Linuxコンテナ）、PowerShell、Windowsブラウザーの試験用プロファイル、ソースZIPを新規展開したフォルダー。`docker info --format '{{.OSType}}'` が `linux` を返し、ホストの `43173` 番ポートが空いていることを確認します。Node.js 24 のLinuxイメージを使うためWindows側へのNode.js導入は不要です。初回のイメージ取得・`npm ci` には通常のレジストリへのアクセスが必要です。
- 代行する場合は、Docker Desktopが動作するWindows端末を接続し、試験用の別コンテナ起動を許可してください。既存Composeも後で照合するなら、そのファイルの場所とAGY-ChatUIのサービス名だけで足ります。`.env`、認証情報、本番のDBやボリュームは提供不要です。

## 別コンテナで試す

ZIPを展開し、`package.json` と `package-lock.json` がある新規フォルダーから実行します。以下は既存Composeを起動・変更せず、ZIPの展開先だけを読み取り専用で渡す例です。ポートを変更する場合は、Windows側の公開先と確認URLをそろえてください。

```powershell
$src = (Get-Location).Path
$session = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
docker run --rm --name agy-ui-acceptance --init --user node `
  --mount "type=bind,source=$src,target=/src,readonly" `
  --publish 127.0.0.1:43173:3000 `
  --env AGY_MODE=mock --env HOST=0.0.0.0 --env PORT=3000 `
  --env DATA_ROOT=/home/node/preview-data --env DB_PATH=/home/node/preview-data/antigravity-chat.db `
  --env INSTALL_DOC_RUNTIME=0 --env ALLOW_PUBLIC_SIGNUP=1 --env TRUST_PROXY=0 `
  --env "SESSION_SECRET=$session" node:24-bookworm `
  sh -lc 'mkdir -p /home/node/preview && cp -R /src/. /home/node/preview && cd /home/node/preview && npm ci --include=dev && npm run build && exec node server/dist/index.js'
```

`0.0.0.0` はコンテナ内の待受です。Windows側には `127.0.0.1` にだけ割り当て、LAN公開・外部転送・本番ボリュームの接続はしません。ローカルで使い捨てのセッション値を生成しますが、表示・共有は不要です。権限や起動条件を満たせない場合はそこで中断します。既存コンテナの停止、管理者設定の変更、権限の緩和で進めません。

## 合格と終了

1. 別のPowerShellで `docker port agy-ui-acceptance 3000/tcp` を実行し、`127.0.0.1:43173` だけが表示されることを確認します。Windowsのブラウザーで `http://127.0.0.1:43173/api/health` を開き、`ok: true` と `agyMode: "mock"` を確認します。違う場合は試験データを入力せず止めます。
2. 同じブラウザープロファイルで `http://127.0.0.1:43173` を開き、試験専用ユーザーと [モック用の入力値](oss-ui-preview-ja.md#3-試用する) だけで、模擬回答のストリーム、ホーム／会話の入力欄、再読み込み後の履歴、回答内ウィジェットの1操作を確認します。本番ユーザー、実AGYのログイン、実データは使いません。
3. 起動した端末で `Ctrl+C`。`agy-ui-acceptance` が終了し、試験用ポートが応答しなくなることを確認します。試験データはコンテナ内のみで、`--rm` によりコンテナ終了時に破棄されます。ZIPの識別情報、Docker Desktop・ブラウザーの版、各項目の合否だけを残します（ログや画面には秘密を含めません）。

この受入はWindowsでの隔離モックの起動と操作確認までです。既存Composeへの組み込み、本番データ移行、認証済み実AGY、iPhone実機は別検証です。
