# Cut&SRT 配布パッケージの作り方

利用者に渡す **Mac 用 / Windows 用** のパッケージを、デスクトップに作ります。各パッケージには `導入ガイド.html` と `Cut&SRT.ccx` が入ります。

```sh
# プラグインフォルダ（manifest.json があるフォルダ）から作る
node packaging/make-packages.mjs --plugin ~/dev/cut-srt/plugin --client ~/Downloads/client_secret_xxx.json

# UXP Developer Tool の「Package」で作った .ccx から作る
node packaging/make-packages.mjs --ccx ~/Desktop/cut-srt_PPRO.ccx --client ~/Downloads/client_secret_xxx.json
```

Node.js 18 以降があれば、依存パッケージのインストールは不要です。

出力（既定はデスクトップ。`--out` で変更可）:

```
Cut&SRT_配布パッケージ/
├── Cut&SRT_Mac.zip        ← Mac の人に渡す
├── Cut&SRT_Windows.zip    ← Windows の人に渡す
├── Cut&SRT_Mac/           （zip の中身。確認用）
│   ├── 導入ガイド.html
│   └── Cut&SRT.ccx
└── Cut&SRT_Windows/
    ├── 導入ガイド.html
    └── Cut&SRT.ccx
```

| オプション | 内容 |
|---|---|
| `--plugin <フォルダ>` | Cut&SRT のプラグインフォルダ。`node_modules`・隠しファイルを除いて `.ccx` にする |
| `--ccx <ファイル>` | 既存の `.ccx`。中身はそのまま、権限だけ 644/755 に直して入れ直す |
| `--client <json>` | Google Cloud からダウンロードした OAuth クライアント JSON。`youtube-client.json` として `.ccx` に同梱する（`client_id` と `client_secret` だけを残す）。同梱しない場合、ガイドにクライアントIDの入力手順が入る |
| `--name <名前>` | 表示名とファイル名（既定: `Cut&SRT`） |
| `--out <フォルダ>` | 出力先（既定: デスクトップ） |

## 気をつけていること

- **文字化け対策**: zip 内のファイル名に UTF-8 フラグを付け、NFC に正規化しています。Mac 標準の zip で固めると、Windows のエクスプローラーで `導入ガイド.html` が文字化けすることがあるためです。
- **権限**: `.ccx` 内のファイルを 644 / フォルダを 755 にしています（000 だと Creative Cloud がインストールに失敗します）。
- **manifest の確認**: YouTube 連携に必要な権限（通信先・ブラウザ起動・ファイル読み込み）が `manifest.json` に無ければ警告を出します。

ガイドの文面は `templates/導入ガイド.template.html` です。`<!--IF:mac-->` / `<!--IF:win-->` / `<!--IF:client-->` / `<!--IF:noclient-->` で囲んだ部分が、OS とクライアント同梱の有無で出し分けられます。

```sh
node --test packaging/test/*.test.mjs
```
