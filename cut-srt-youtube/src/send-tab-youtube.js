"use strict";

// Cut&SRT「送る」タブに差し込む YouTube 限定公開アップロード欄。
//
//   const { mountYouTubeSend } = require("./cut-srt-youtube/src/send-tab-youtube");
//   mountYouTubeSend(document.querySelector("#send-youtube"), {
//     getVideoFile: async () => lastExportPath,       // 書き出し済み動画のパス（無ければファイル選択を出す）
//     getDefaultTitle: async () => activeSequenceName, // タイトル初期値
//     onUploaded: (result) => { ... result.url ... },  // 例: Slack送信文にリンクを差し込む
//   });

const { requestDeviceCode, pollForToken } = require("./youtube-oauth");
const { AccountStore } = require("./youtube-accounts");
const { uploadUnlisted } = require("./youtube-uploader");

const KEY_CLIENT = "cutsrt.youtube.client";
const KEY_HISTORY = "cutsrt.youtube.history";
const HISTORY_LIMIT = 5;

function defaultAdapters() {
  return require("./uxp-adapters");
}

function formatBytes(n) {
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + "GB";
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + "MB";
  return Math.max(1, Math.round(n / 1024)) + "KB";
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// UXP の CSS 対応範囲に合わせて gap や details は使わない
const STYLES = `
.ytsend [hidden] { display: none !important; }
.ytsend { font-size: 12px; color: #e8e8e8; padding: 10px 0; }
.ytsend-head { display: flex; align-items: center; margin-bottom: 10px; }
.ytsend-logo { width: 18px; height: 12px; border-radius: 3px; background: #ff0033; margin-right: 8px; position: relative; }
.ytsend-logo::after { content: ""; position: absolute; left: 7px; top: 3px; border-left: 5px solid #fff; border-top: 3px solid transparent; border-bottom: 3px solid transparent; }
.ytsend-title { font-weight: 700; font-size: 13px; flex: 1; }
.ytsend-label { display: block; margin: 0 0 10px; color: #b8b8b8; }
.ytsend-row { display: flex; align-items: center; margin-top: 4px; }
.ytsend-row > * { margin-right: 6px; }
.ytsend-row > *:last-child { margin-right: 0; }
.ytsend-row-between { justify-content: space-between; }
.ytsend-input, .ytsend-select { flex: 1; min-width: 0; width: 100%; box-sizing: border-box; margin-top: 4px; padding: 5px 7px; color: #f0f0f0; background: #1e1e1e; border: 1px solid #4a4a4a; border-radius: 4px; font-size: 12px; }
.ytsend-row .ytsend-input, .ytsend-row .ytsend-select { margin-top: 0; }
.ytsend-btn { padding: 5px 10px; color: #f0f0f0; background: #3a3a3a; border: 1px solid #555; border-radius: 4px; font-size: 12px; white-space: nowrap; }
.ytsend-btn:hover { background: #474747; }
.ytsend-btn[disabled] { opacity: 0.45; }
.ytsend-btn-primary { background: #2d6ee0; border-color: #2d6ee0; }
.ytsend-btn-quiet { background: transparent; }
.ytsend-btn-upload { display: block; width: 100%; padding: 10px; font-size: 13px; font-weight: 700; background: #d8002b; border-color: #d8002b; border-radius: 6px; color: #fff; }
.ytsend-btn-upload:hover { background: #ee0a38; }
.ytsend-link-btn { background: none; border: none; color: #8ab4ff; font-size: 12px; padding: 2px 4px; }
.ytsend-settings, .ytsend-connect, .ytsend-result, .ytsend-history { margin: 0 0 10px; padding: 10px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; }
.ytsend-result { margin-top: 10px; border-color: rgba(60, 200, 120, 0.5); }
.ytsend-result-label { color: #6fdc9b; font-weight: 700; margin-bottom: 6px; }
.ytsend-url { font-family: Menlo, Consolas, monospace; }
.ytsend-step { margin: 4px 0; }
.ytsend-step-no { display: inline-block; width: 16px; height: 16px; line-height: 16px; margin-right: 6px; text-align: center; border-radius: 8px; background: #2d6ee0; color: #fff; font-size: 10px; font-weight: 700; }
.ytsend-code { margin: 6px 0 8px 22px; font-family: Menlo, Consolas, monospace; font-size: 20px; font-weight: 700; letter-spacing: 2px; color: #fff; }
.ytsend-progress { margin-top: 10px; }
.ytsend-bar { height: 6px; background: #333; border-radius: 3px; overflow: hidden; }
.ytsend-bar-fill { height: 6px; width: 0; background: #ff3355; }
.ytsend-note { color: #a8a8a8; margin: 4px 0; }
.ytsend-warn { color: #ffc861; margin: 6px 0 0; }
.ytsend-error { color: #ff7b7b; margin: 8px 0 0; }
.ytsend-history { margin-top: 10px; }
.ytsend-history-head { color: #b8b8b8; margin-bottom: 4px; }
.ytsend-history-item { display: flex; justify-content: space-between; padding: 3px 0; border-top: 1px solid rgba(255,255,255,0.06); cursor: pointer; }
.ytsend-history-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 8px; }
.ytsend-history-url { color: #8ab4ff; font-family: Menlo, Consolas, monospace; white-space: nowrap; }
`;

function injectStyles(doc) {
  if (!doc || doc.getElementById("ytsend-styles")) return;
  const style = doc.createElement("style");
  style.id = "ytsend-styles";
  style.textContent = STYLES;
  (doc.head || doc.body || doc.documentElement).appendChild(style);
}

const TEMPLATE = `
<div class="ytsend">
  <div class="ytsend-head">
    <span class="ytsend-logo" aria-hidden="true"></span>
    <span class="ytsend-title">YouTube 限定公開</span>
    <button type="button" class="ytsend-link-btn" data-ref="settingsToggle">設定</button>
  </div>

  <div class="ytsend-settings" data-ref="settings" hidden>
    <p class="ytsend-note">Google Cloud の OAuth クライアント（種類:「テレビと入力が限られたデバイス」）を入力します。配布パッケージに youtube-client.json が同梱されていれば不要です。</p>
    <label class="ytsend-label">クライアントID<input class="ytsend-input" data-ref="clientId" type="text" spellcheck="false"></label>
    <label class="ytsend-label">クライアントシークレット<input class="ytsend-input" data-ref="clientSecret" type="password" spellcheck="false"></label>
    <div class="ytsend-row"><button type="button" class="ytsend-btn" data-ref="saveClient">保存</button></div>
  </div>

  <div class="ytsend-account">
    <label class="ytsend-label">アップロード先アカウント
      <div class="ytsend-row">
        <select class="ytsend-select" data-ref="accountSelect"></select>
        <button type="button" class="ytsend-btn" data-ref="addAccount">＋ 追加</button>
        <button type="button" class="ytsend-btn ytsend-btn-quiet" data-ref="removeAccount" title="選択中のアカウントの連携を解除">解除</button>
      </div>
    </label>
  </div>

  <div class="ytsend-connect" data-ref="connect" hidden>
    <div class="ytsend-step"><span class="ytsend-step-no">1</span>ブラウザでGoogleのページが開きます（開かなければ「Googleを開く」）</div>
    <div class="ytsend-step"><span class="ytsend-step-no">2</span>このコードを入力（コピー済み）</div>
    <div class="ytsend-code" data-ref="userCode">----</div>
    <div class="ytsend-step"><span class="ytsend-step-no">3</span>アップロードしたいチャンネルを選んで「許可」</div>
    <div class="ytsend-row">
      <button type="button" class="ytsend-btn ytsend-btn-primary" data-ref="openVerify">Googleを開く</button>
      <button type="button" class="ytsend-btn" data-ref="copyCode">コードをコピー</button>
      <button type="button" class="ytsend-btn ytsend-btn-quiet" data-ref="cancelConnect">キャンセル</button>
    </div>
    <p class="ytsend-note" data-ref="connectStatus">許可されるのを待っています…</p>
  </div>

  <label class="ytsend-label">タイトル（空欄なら自動）<input class="ytsend-input" data-ref="title" type="text"></label>

  <button type="button" class="ytsend-btn ytsend-btn-upload" data-ref="upload">YouTubeに限定公開でアップロード</button>

  <div class="ytsend-progress" data-ref="progressBox" hidden>
    <div class="ytsend-bar"><div class="ytsend-bar-fill" data-ref="progressFill"></div></div>
    <div class="ytsend-row ytsend-row-between">
      <span class="ytsend-note" data-ref="progressText">準備中…</span>
      <button type="button" class="ytsend-link-btn" data-ref="cancelUpload">中止</button>
    </div>
  </div>

  <div class="ytsend-result" data-ref="result" hidden>
    <div class="ytsend-result-label" data-ref="resultLabel">リンクを発行しました（コピー済み）</div>
    <div class="ytsend-row">
      <input class="ytsend-input ytsend-url" data-ref="resultUrl" type="text" readonly>
      <button type="button" class="ytsend-btn" data-ref="copyUrl">コピー</button>
      <button type="button" class="ytsend-btn" data-ref="openUrl">開く</button>
    </div>
    <p class="ytsend-warn" data-ref="resultWarn" hidden></p>
  </div>

  <p class="ytsend-error" data-ref="error" hidden></p>

  <div class="ytsend-history" data-ref="historyBox" hidden>
    <div class="ytsend-history-head">最近のアップロード（クリックでリンクをコピー）</div>
    <div data-ref="historyList"></div>
  </div>
</div>`;

/**
 * @param {HTMLElement} container
 * @param {object} [options]
 * @param {() => Promise<string|object|null>} [options.getVideoFile] 書き出し済み動画のパス、または {name,size,readChunk}
 * @param {() => Promise<string>} [options.getDefaultTitle]
 * @param {(result:object) => void} [options.onUploaded]
 * @param {{clientId:string, clientSecret:string}} [options.client] 指定があれば同梱設定より優先
 * @param {object} [options.adapters] テスト用に UXP アダプターを差し替える
 * @param {Function} [options.fetch]
 */
function mountYouTubeSend(container, options = {}) {
  const adapters = options.adapters || defaultAdapters();
  const fetchImpl = options.fetch || ((...args) => fetch(...args));
  if (options.injectStyles !== false) injectStyles(container.ownerDocument);
  container.innerHTML = TEMPLATE;
  const ref = {};
  container.querySelectorAll("[data-ref]").forEach((el) => {
    ref[el.getAttribute("data-ref")] = el;
  });

  let client = null;
  let store = null;
  let connectAbort = null;
  let uploadAbort = null;
  let verificationUrl = "";
  let busy = false;

  const show = (el, visible) => {
    if (visible) el.removeAttribute("hidden");
    else el.setAttribute("hidden", "");
  };
  const setError = (msg) => {
    ref.error.textContent = msg || "";
    show(ref.error, !!msg);
  };

  async function resolveClient() {
    if (options.client && options.client.clientId) return options.client;
    const saved = await adapters.localStorageAdapter.get(KEY_CLIENT);
    if (saved) {
      try {
        const c = JSON.parse(saved);
        if (c.clientId) return c;
      } catch (e) {
        /* 壊れた設定は無視 */
      }
    }
    return adapters.loadBundledClientConfig();
  }

  async function init() {
    client = await resolveClient();
    if (client) {
      ref.clientId.value = client.clientId || "";
      ref.clientSecret.value = client.clientSecret || "";
    }
    store = new AccountStore({
      fetch: fetchImpl,
      storage: adapters.localStorageAdapter,
      secureStorage: adapters.secureStorageAdapter,
      client: client || { clientId: "", clientSecret: "" },
    });
    if (!client) {
      show(ref.settings, true);
      setError("YouTube連携の設定がありません。「設定」にクライアントIDを入力してください。");
    }
    if (options.getDefaultTitle) {
      try {
        ref.title.placeholder = (await options.getDefaultTitle()) || "";
      } catch (e) {
        /* タイトル取得失敗は無視 */
      }
    }
    await renderAccounts();
    await renderHistory();
  }

  async function renderAccounts() {
    const accounts = await store.list();
    const selected = await store.getSelectedId();
    ref.accountSelect.innerHTML = accounts.length
      ? accounts
          .map(
            (a) =>
              `<option value="${escapeHtml(a.channelId)}"${a.channelId === selected ? " selected" : ""}>${escapeHtml(a.title)}</option>`
          )
          .join("")
      : `<option value="">（アカウント未追加）</option>`;
    ref.accountSelect.disabled = !accounts.length;
    ref.removeAccount.disabled = !accounts.length;
    updateUploadButton();
  }

  function updateUploadButton() {
    ref.upload.disabled = busy || !ref.accountSelect.value || !client;
  }

  async function renderHistory() {
    const raw = await adapters.localStorageAdapter.get(KEY_HISTORY);
    let items = [];
    try {
      items = raw ? JSON.parse(raw) : [];
    } catch (e) {
      items = [];
    }
    ref.historyList.innerHTML = items
      .map(
        (h) =>
          `<div class="ytsend-history-item" data-url="${escapeHtml(h.url)}"><span class="ytsend-history-title">${escapeHtml(h.title)}</span><span class="ytsend-history-url">${escapeHtml(h.url)}</span></div>`
      )
      .join("");
    show(ref.historyBox, items.length > 0);
  }

  async function pushHistory(result) {
    const raw = await adapters.localStorageAdapter.get(KEY_HISTORY);
    let items = [];
    try {
      items = raw ? JSON.parse(raw) : [];
    } catch (e) {
      items = [];
    }
    items.unshift({ title: result.title, url: result.url, at: new Date().toISOString() });
    await adapters.localStorageAdapter.set(KEY_HISTORY, JSON.stringify(items.slice(0, HISTORY_LIMIT)));
    await renderHistory();
  }

  // --- アカウント追加（デバイスフロー） ---
  async function startConnect() {
    if (!client) {
      show(ref.settings, true);
      setError("先に「設定」でクライアントIDを保存してください。");
      return;
    }
    setError("");
    const abort = { aborted: false };
    connectAbort = abort;
    ref.addAccount.disabled = true;
    try {
      const code = await requestDeviceCode({ fetch: fetchImpl, clientId: client.clientId });
      verificationUrl = code.verificationUrl;
      ref.userCode.textContent = code.userCode;
      ref.connectStatus.textContent = "許可されるのを待っています…";
      show(ref.connect, true);
      // コードは自動でコピーしておく（ページで貼り付けるだけで済む）
      await adapters.copyText(code.userCode);
      await adapters.openExternal(verificationUrl).catch(() => {});
      const token = await pollForToken({
        fetch: fetchImpl,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        deviceCode: code.deviceCode,
        interval: code.interval,
        expiresIn: code.expiresIn,
        signal: abort,
      });
      ref.connectStatus.textContent = "チャンネル情報を取得しています…";
      const account = await store.addFromToken(token);
      show(ref.connect, false);
      await renderAccounts();
      ref.accountSelect.value = account.channelId;
    } catch (e) {
      show(ref.connect, false);
      if (e.code !== "cancelled") setError(e.message);
    } finally {
      if (connectAbort === abort) connectAbort = null;
      ref.addAccount.disabled = false;
    }
  }

  // --- ワンボタンアップロード ---
  async function runUpload() {
    const channelId = ref.accountSelect.value;
    if (!channelId || busy) return;
    setError("");
    show(ref.result, false);
    busy = true;
    updateUploadButton();
    const abort = { aborted: false };
    uploadAbort = abort;
    try {
      let file = options.getVideoFile ? await options.getVideoFile() : null;
      if (typeof file === "string") file = await adapters.fileSourceFromPath(file);
      if (!file) file = await adapters.pickVideoFile();
      if (!file) return;

      const title = ref.title.value.trim() || ref.title.placeholder || "";
      show(ref.progressBox, true);
      ref.progressFill.style.width = "0%";
      ref.progressText.textContent = "アップロードを開始しています…";

      const result = await uploadUnlisted({
        fetch: fetchImpl,
        getAccessToken: (force) => store.getAccessToken(channelId, { forceRefresh: force }),
        file,
        metadata: { title, fileName: file.name },
        signal: abort,
        onProgress: ({ sent, total, ratio }) => {
          const pct = Math.floor(ratio * 100);
          ref.progressFill.style.width = pct + "%";
          ref.progressText.textContent = `アップロード中… ${pct}%（${formatBytes(sent)} / ${formatBytes(total)}）`;
        },
      });

      const copied = await adapters.copyText(result.url);
      ref.resultUrl.value = result.url;
      ref.resultLabel.textContent = copied ? "リンクを発行しました（コピー済み）" : "リンクを発行しました";
      ref.resultWarn.textContent = result.warning || "";
      show(ref.resultWarn, !!result.warning);
      show(ref.result, true);
      await pushHistory(result);
      if (options.onUploaded) options.onUploaded(result);
    } catch (e) {
      if (e.code !== "cancelled") setError(e.message);
    } finally {
      show(ref.progressBox, false);
      busy = false;
      if (uploadAbort === abort) uploadAbort = null;
      updateUploadButton();
    }
  }

  // --- イベント ---
  ref.settingsToggle.addEventListener("click", () => show(ref.settings, ref.settings.hasAttribute("hidden")));
  ref.saveClient.addEventListener("click", async () => {
    const clientId = ref.clientId.value.trim();
    const clientSecret = ref.clientSecret.value.trim();
    if (!clientId) {
      setError("クライアントIDを入力してください。");
      return;
    }
    client = { clientId, clientSecret };
    store.client = client;
    await adapters.localStorageAdapter.set(KEY_CLIENT, JSON.stringify(client));
    show(ref.settings, false);
    setError("");
    updateUploadButton();
  });
  ref.accountSelect.addEventListener("change", async () => {
    if (ref.accountSelect.value) await store.select(ref.accountSelect.value);
    updateUploadButton();
  });
  ref.addAccount.addEventListener("click", startConnect);
  ref.removeAccount.addEventListener("click", async () => {
    const id = ref.accountSelect.value;
    if (!id) return;
    await store.remove(id);
    await renderAccounts();
  });
  ref.openVerify.addEventListener("click", () => verificationUrl && adapters.openExternal(verificationUrl));
  ref.copyCode.addEventListener("click", () => adapters.copyText(ref.userCode.textContent));
  ref.cancelConnect.addEventListener("click", () => {
    if (connectAbort) connectAbort.aborted = true;
    show(ref.connect, false);
  });
  ref.upload.addEventListener("click", runUpload);
  ref.cancelUpload.addEventListener("click", () => {
    if (uploadAbort) uploadAbort.aborted = true;
  });
  ref.copyUrl.addEventListener("click", () => adapters.copyText(ref.resultUrl.value));
  ref.openUrl.addEventListener("click", () => ref.resultUrl.value && adapters.openExternal(ref.resultUrl.value));
  ref.historyList.addEventListener("click", (ev) => {
    let el = ev.target;
    while (el && el !== ref.historyList && !(el.getAttribute && el.getAttribute("data-url"))) el = el.parentNode;
    if (!el || el === ref.historyList) return;
    adapters.copyText(el.getAttribute("data-url"));
  });

  const ready = init().catch((e) => setError(e.message));
  return {
    ready,
    upload: runUpload,
    refresh: renderAccounts,
  };
}

module.exports = { mountYouTubeSend };
