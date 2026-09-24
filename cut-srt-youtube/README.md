# Cut&SRT「送る」タブ用 YouTube 限定公開アップロード

アカウントを選んでおけば、ボタン1つで書き出し済みの動画を **YouTube に限定公開でアップロードし、`https://youtu.be/…` のリンクを発行して自動でコピー** します。

- 複数チャンネルを登録でき、選んだアカウントは次回も覚えている
- 通信が途切れても受信済みの位置から自動で再開する（再開可能アップロード）
- アップロード中にアクセストークンが切れても自動更新する
- ログイン情報（リフレッシュトークン）は UXP の `secureStorage` に保存する
- 最近の5件のリンクを再コピーできる

UI のプレビュー（Google 側は模擬）: `harness/preview.html` をブラウザで開く。

![送るタブのYouTube欄](../packaging/templates/send-tab-youtube.png)

## ファイル

| ファイル | 役割 |
|---|---|
| `src/youtube-oauth.js` | Google OAuth デバイスフロー（コード入力方式）とトークン更新 |
| `src/youtube-accounts.js` | 連携アカウントの保存・選択・解除、アクセストークンの取得 |
| `src/youtube-uploader.js` | 再開可能アップロード（`privacyStatus: "unlisted"`）とリンク生成 |
| `src/uxp-adapters.js` | UXP 固有処理（ストレージ、ファイル読み込み、ブラウザ起動、クリップボード） |
| `src/send-tab-youtube.js` | 「送る」タブに差し込む UI（`mountYouTubeSend`） |
| `manifest-permissions.json` | Cut&SRT の `manifest.json` に足す権限 |
| `youtube-client.example.json` | 同梱する OAuth クライアント設定の例 |

## Cut&SRT への組み込み

1. `src/` を Cut&SRT のプラグインフォルダにコピーする（例: `lib/youtube/`）。
2. `manifest-permissions.json` の `requiredPermissions` を Cut&SRT の `manifest.json` にマージする。
3. 「送る」タブに置き場所を作り、マウントする。

   ```html
   <div id="send-youtube"></div>
   ```

   ```js
   const { mountYouTubeSend } = require("./lib/youtube/send-tab-youtube");

   mountYouTubeSend(document.getElementById("send-youtube"), {
     // 書き出し済み動画のネイティブパスを返す。null ならファイル選択ダイアログを出す
     getVideoFile: async () => lastExportedPath,
     // タイトル欄が空のときに使う名前
     getDefaultTitle: async () => activeSequenceName,
     // 完了時。result.url が限定公開リンク（既にクリップボードにも入っている）
     onUploaded: (result) => {
       /* 例: Slack 送信文にリンクを差し込む */
     },
   });
   ```

4. 配布者の OAuth クライアント JSON を `youtube-client.json` としてプラグインフォルダ直下に置く（`../packaging` の `--client` でも同梱できる）。

## 配布者がやる Google Cloud の準備（最初に1回）

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作る。
2. 「API とサービス」→「ライブラリ」で **YouTube Data API v3** を有効にする。
3. 「Google Auth Platform」（OAuth 同意画面）を設定する。
   - 対象: **外部**。アプリ名は「Cut&SRT」など利用者に分かる名前にする
   - データアクセス（スコープ）: `https://www.googleapis.com/auth/youtube` を追加
   - 公開ステータスが **テスト** のあいだは、利用者の Gmail を「テストユーザー」に追加する（最大100人）。テスト中はリフレッシュトークンが **7日で失効** するため、毎週ログインし直しになる。避けたい場合は「アプリを公開」で本番にする（未確認アプリの警告は出るが使える）
4. 「クライアント」→「クライアントを作成」→ 種類 **テレビと入力が限られたデバイス** を選び、JSON をダウンロードする。これが `youtube-client.json`。
5. **YouTube API の監査を申請する。** 2020年7月28日以降に作ったプロジェクトは、監査を通るまで API でアップロードした動画が **強制的に非公開** になる（限定公開にならない）。申請は YouTube API Services の Audit and Quota Extension Form から行う。監査前でもアップロード自体はでき、パネルには「限定公開にならなかった」警告が出る。

## 仕様メモ

- **デバイスフローを使う理由**: UXP パネルはローカル HTTP サーバーを立てられないため、ブラウザからリダイレクトを受けるループバック方式が使えない。`youtube.upload` スコープはデバイスフローで許可されていないため、アップロードもできる `youtube` スコープを要求する。
- **アップロード上限**: `videos.insert` の上限は Google Cloud プロジェクト単位。同じクライアントを配った利用者全員で共有する。上限に達すると日本語のエラーを出す。
- **大きな動画**: UXP の `fs.open` / `fs.read` で 8MiB ずつ読むので、動画全体をメモリに載せない。`fs` が使えない環境では丸ごと読み込んでから送る。
- タイトル・説明の `<` `>` は YouTube に拒否されるため全角に置き換える。タイトルは100文字まで。

## テスト

```sh
cd cut-srt-youtube
npm test                        # 偽の Google/YouTube を相手にした単体テスト
node harness/build-preview.js   # harness/preview.html を作り直す
```

実際の Premiere Pro / Google アカウントでの動作確認は、Cut&SRT に組み込んでから行う必要がある。
