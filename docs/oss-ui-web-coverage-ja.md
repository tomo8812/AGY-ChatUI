# Web版UIの移行範囲

比較対象は [openclawzhangchong/chatgpt-ui の 1bcb6d6](https://github.com/openclawzhangchong/chatgpt-ui/tree/1bcb6d69d184447e0661a832f706723e1f154109) です。静的デモと、同じ画面にローカルサービスを接続した場合を区別しています。ChatGPT公式Web版との完全一致を確認したものではありません。

**移行済み**は今回追加・改修した画面や挙動、**既存**は今回より前から利用できる機能、**近似**は目的が同じでも配置・動作・仕組みが異なるもの、**未対応**は対応する操作がないものです。

## 会話・ナビゲーション

| 比較元の画面・状態 | AGY-ChatUIの状態 | AGY側の根拠 |
| --- | --- | --- |
| 起動時のサンプル会話、新規・空状態、既存チャットの再表示 | **移行済み**：中央見出しと明暗の画面。**既存**：実会話の復元。比較元の初期サンプルを自動表示する挙動は採用していません。 | `ChatView.tsx`、`fidelity-web.css`、`qa-web-oss-fidelity.spec.ts` |
| サイドバーを開閉、新規チャット、選択中・未選択の履歴 | **移行済み**：幅・配色、所有者別に保存する折りたたみ、履歴の「…」操作。**移行済み**：PCでは完全に非表示（幅0）になり、ヘッダーの同じボタンで再開。AGYでは閉じたときも新規と履歴検索をヘッダーから使えます。 | `Sidebar.tsx`、`fidelity-web.css`、`qa-sidebar-priority.spec.ts` |
| 履歴検索：入力、結果、結果なし、履歴へ移動 | **既存**：タイトル・本文検索、IME、キーボード、遅い応答・失敗時の再試行。**移行済み**：検索欄のショートカット表示とダイアログの外観調整。 | `Sidebar.tsx`、`qa-chat-history-search.spec.ts` |
| 狭い幅のドロワー、背景のタップ、端からの開閉スワイプ | **既存**：狭幅でのドロワーと背景から閉じる操作。**未対応**：比較元の画面端スワイプ。ブラウザーの戻る等のジェスチャーとの競合を確認する必要があります。 | `Sidebar.tsx`、`layoutMode.ts`、`sidebar-native-drawer.css` |
| モデルボタン、候補、現在値、選択、閉じる | **移行済み**：Webヘッダーのモデル選択。**近似**：比較元のプリセットや提供者設定ではなく、既存のACP選択肢と同じパネルを開きます。 | `HeaderBar.tsx`、`EffortBar.tsx`、`qa-account-controls.spec.ts` |
| 上部のテーマボタン、プロフィールのメニューと設定／ログアウト | **移行済み**：右上の明暗切り替え、アカウントメニューから既存設定・この端末のログアウトを開く導線。**既存**：設定内の明／暗／システム、実ログイン・ログアウト。左下は既存の設定ショートカットです。 | `DesktopAccountControls.tsx`、`SettingsModal.tsx`、`qa-web-oss-fidelity.spec.ts` |
| 会話の共有メニュー：リンク、公開リンク／拡張版の全文コピー | **移行済み**：所有者認証が必要な会話リンクをコピー。**移行済み**：会話本文のプレビュー、全文コピー、Markdown／Word保存。**未対応**：認証不要の公開URL。比較元でも公開作成は静的デモの表示だけです。 | `DesktopChatLink.tsx`、`qa-web-oss-fidelity.spec.ts` |
| ロゴメニュー、一時チャット、GPT人物テンプレート、ホーム提案カード | **移行済み**：空の新規画面にだけ表示し、入力欄へ本文を入れる提案カード（自動送信なし）。**未対応**：ロゴメニュー、非保存モード、全会話向け人物テンプレート。**既存**：プロジェクト共有指示、ユーザーが選ぶスキル。専用機能と同等ではありません。 | `DesktopPromptStarters.tsx`、`Sidebar.tsx`、`ProjectModal.tsx`、`SkillsModal.tsx` |

## 入力・回答・実行状態

| 比較元の画面・状態 | AGY-ChatUIの状態 | AGY側の根拠 |
| --- | --- | --- |
| 新規／会話中の入力、ツール選択、添付、複数行・IME・送信 | **既存**：入力、下書き、IME、添付、スキル・コマンド、実際のACP送信。**移行済み**：画像サムネイルと削除、空状態から長文まで上段入力・下段操作の二段配置。**近似**：比較元の4枚制限や入力内ツールの種別は同一ではありません。 | `ChatView.tsx`、`DraftAttachmentTray.tsx`、`qa-composer-controls.spec.ts` |
| 生成待ち、逐次表示、思考の展開・折りたたみ、Markdown・コード | **既存／移行済み**：待機・部分表示、思考・作業履歴、コードや成果物の実表示。**近似**：AGYはACP／WebSocket、比較元はOpenAI互換API／SSE。段階表示や描画タイミングの完全一致は未確認です。 | `ChatView.tsx`、`MarkdownContent.tsx`、`client-manager.ts`、`qa-oss-response.spec.ts` |
| 送信ボタンが停止に変化、Escで停止、手動停止後は部分回答を残す、エラー | **既存**：ACPの停止操作、部分回答、エラーや再接続の表示。**近似**：停止ボタンと送信の構成が異なります。**移行済み**：PC入力欄で実行中のときだけEscで既存の停止操作（変換・メニュー・承認・順番待ちのときは対象外）。 | `ChatView.tsx`、`App.tsx`、`acceptance-chat-lifecycle.spec.ts` |
| ユーザー発言のコピー・編集、回答のコピー・高低評価・朗読・再生成 | **移行済み**：回答の評価、端末読み上げ、本文選択・共有前確認・Markdown保存。**既存**：コピー。**近似**：送信済み発言の本文を同じ会話の下書きに追加。既存の本文・添付・履歴を上書きせず、手動送信。**未対応**：既存回答を置き換える再生成。履歴を消して再送する比較元の実装は、ACPの会話状態と食い違うため採用していません。 | `AnswerActions.tsx`、`AnswerCopyButton.tsx`、`ChatView.tsx` |
| マイク開始、音声入力→自動送信→返信の自動朗読、音色・試聴、音声モード | **近似**：ユーザーが選んだ回答の端末読み上げのみ。**移行済み**：端末内の読み上げ音声の選択・試聴と会話内の停止操作、録音の試聴と明示添付。読み上げ位置の表示や制御、実機音質、通話はこの検証に含まれない。**未対応**：文字起こし、自動発話、音声会話・画面共有。比較元のモード選択にも表示のみの項目があります。 | `AnswerActions.tsx` |
| ツールの読み込み・稼働中・結果・ファイル、接続状態 | **既存／移行済み**：ACP由来の作業履歴、ツール入出力、ファイル、承認。**近似**：比較元のツール箱や接続パネルはAGYの管理画面と別物です。 | `ChatView.tsx`、`McpModal.tsx`、`client-manager.ts` |
| 複数会話の保持、版を跨ぐ会話、古い文脈の自動圧縮 | **既存**：アカウント別のSQLiteとWebSocket同期。**近似**：比較元のIndexedDBではありません。**未対応**：比較元方式の自動要約・画像縮退。AGY側でネイティブ文脈を置き換えていません。 | `database.ts`、`App.tsx`、`ws.ts` |

## 設定・テスト用画面・ローカル管理

| 比較元の画面・状態 | AGY-ChatUIの状態 | AGY側の根拠 |
| --- | --- | --- |
| 設定ダイアログ／一般：テーマ、アクセント色、言語、原文表示、全アーカイブ、一時チャット | **近似**：AGY独自の設定分類と明／暗／システム。**移行済み**：個別のアーカイブと復元、既存のアーカイブ一覧から本人の会話を最大50件選択して確認後にまとめてアーカイブ。**移行済み**：デスクトップWebの6色アクセントと既定への切替。**未対応**：選択せず全履歴を即時に処理する設定、任意色・言語設定、全会話の原文切替、非保存モード（ファイル単位のソース表示とは別）。 | `SettingsModal.tsx`、`settings-web.css` |
| 通知、定刻タスク通知、メール要約 | **既存**：応答完了通知・端末許可・テスト通知。**未対応**：現行版での時刻予約、メール要約。 | `SettingsModal.tsx`、`scheduler.ts` |
| 個人化：全チャット共通の指示、記憶の一覧／削除／全消去 | **未対応**：全会話に自動適用される個人化・Memory管理。**既存**：プロフィールと設定・範囲を限定したプロジェクト指示。比較元の記憶は画面内の例示データです。 | `ProjectModal.tsx`、`client-manager.ts` |
| データ制御：学習使用・分析の同意、アカウント全体のエクスポート・削除 | **未対応**：比較元のスイッチや破壊操作を模した設定。比較元でも一部はデモです。**既存**：会話単位の削除と成果物の保存。 | `Sidebar.tsx`、`chat-routes.ts`、`ArtifactWorkspace` |
| 接続アプリ、認証方式、MFA、端末管理、アカウント、プラン | **既存**：実Antigravity連携、Webセッション、当端末／全端末のログアウト。**近似**：MCP管理は外部アプリストアではありません。**未対応**：Drive／OneDrive／Notionの専用接続、MFAや端末一覧、ChatGPTプラン。比較元にもデモ項目があります。 | `SettingsModal.tsx`、`auth-routes.ts`、`McpModal.tsx` |
| ライブラリ／Sora／アップグレードのデモ、拡張版のツール箱／エクスポート／About | **移行済み**：所有者の保存済み成果物ライブラリ（名前検索・会話／プロジェクト範囲・ページ送り、既存ワークスペースで開く）と会話全体のWord／Markdown保存。**近似**：診断・バージョンとMCP管理。**未対応**：動画生成・プラン表示、エクスポート先をOSで開く操作。拡張版の「ローカルデータ全消去」に相当する操作も追加していません。 | `ArtifactWorkspace`、`SettingsModal.tsx`、`McpModal.tsx` |
| 管理者ログイン＋8画面：モデル、人設定、提案カード、対話・朗読既定、ブランド、MCP、システム、管理者アカウント | **既存／近似**：AGYの管理者ロール、ユーザー作成、MCP設定、診断、ACPモデル、ユーザー設定。**未対応**：参照の独立管理画面、提供者モデルプール、人設定／提案カード、全体対話・音色・ブランド編集、参照式管理者情報変更。 | `SettingsModal.tsx`、`McpModal.tsx`、`EffortBar.tsx`、`auth-routes.ts` |
| EXE、OSのトレイ常駐、PCローカルのツール実装・TTSサービス | **対象外**：ブラウザー／PWAとAGYサーバーを対象にしています。比較元のOSシェル、提供者API、ツール実装を移植する仕様ではありません。 | `README.md`、`server/src/index.ts` |
| Dot | **Coming soon**：比較元のWebにはDot専用画面の原型がありません。Web側に対応機能のない入口は置いていません。 | `HeaderBar.tsx`、`Sidebar.tsx` |

## 根拠と検証範囲

- 比較元の静的画面：[`index.html`](https://github.com/openclawzhangchong/chatgpt-ui/blob/1bcb6d69d184447e0661a832f706723e1f154109/index.html)。サイドバー・ヘッダーはL430–L554、会話／設定はL557–L900、イベント処理はL997–L1440。
- 比較元の拡張：[`realchat.js`](https://github.com/openclawzhangchong/chatgpt-ui/blob/1bcb6d69d184447e0661a832f706723e1f154109/realchat.js)、[`dynamic.js`](https://github.com/openclawzhangchong/chatgpt-ui/blob/1bcb6d69d184447e0661a832f706723e1f154109/dynamic.js)、[`toolbox.js`](https://github.com/openclawzhangchong/chatgpt-ui/blob/1bcb6d69d184447e0661a832f706723e1f154109/toolbox.js)、[`voice.js`](https://github.com/openclawzhangchong/chatgpt-ui/blob/1bcb6d69d184447e0661a832f706723e1f154109/voice.js)、[`admin.html`](https://github.com/openclawzhangchong/chatgpt-ui/blob/1bcb6d69d184447e0661a832f706723e1f154109/admin.html)。
- AGY側は、[Webの起動・履歴・リンク試験](../e2e/qa-web-oss-fidelity.spec.ts)、[履歴検索](../e2e/qa-chat-history-search.spec.ts)、[入力操作](../e2e/qa-composer-controls.spec.ts)、[会話ライフサイクル](../e2e/acceptance-chat-lifecycle.spec.ts)に対応する操作をモックのChromium等で確認しました。全画面・全状態の画像差分、実アカウントでのAGY生成、Windows PC実機、モバイル実機の一致までは確認していません。

> v3更新：送信済みの自分の本文を履歴を変えずに下書きへ追加し、会話の本文をコピー／Markdown保存できるようになりました。回答の差し替え、Word保存、公開リンクは未対応です。[操作と制約](oss-ui-conversation-v3-ja.md)

> v4更新：新規チャットに手動送信用の入力案を表示し、チャット単位のアーカイブ／検索／復元を追加しました。一括アーカイブや管理者の入力案編集画面は未対応です。[試し方](oss-ui-lifecycle-v4-ja.md)

> v6更新：会話のWord保存・端末のテキスト共有と、進行中のチャット一覧を追加。公開URL、管理者用プロフィール提供者設定は未対応です。[操作と範囲](oss-ui-share-work-v6-ja.md)

> v21更新：本人の保存済み会話から最大50件を選び、題名・日時と件数を確認して「まとめてアーカイブ」。進行・承認待ち・本文・添付・ピンは維持し、従来の一覧から復元できます。原典の全件操作はデモのため、そのまま追加していません。[操作と確認事項](oss-ui-batch-archive-v21-ja.md)
