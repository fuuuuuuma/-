"use strict";

// 送るタブのYouTube欄をブラウザだけで確認するためのプレビューを作る。
// Google / YouTube は偽物（test/fake-google.js）なので、実際にはアップロードされない。
//   node harness/build-preview.js  →  harness/preview.html をブラウザで開く

const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const modules = {
  "./youtube-oauth": "src/youtube-oauth.js",
  "./youtube-accounts": "src/youtube-accounts.js",
  "./youtube-uploader": "src/youtube-uploader.js",
  "./send-tab-youtube": "src/send-tab-youtube.js",
  "./fake-google": "test/fake-google.js",
};

const registry = Object.entries(modules)
  .map(([id, file]) => {
    const code = fs.readFileSync(path.join(root, file), "utf8");
    return `${JSON.stringify(id)}: function (module, exports, require) {\n${code}\n}`;
  })
  .join(",\n");

const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>送るタブ YouTube プレビュー</title>
<style>
  body { margin: 0; min-height: 100vh; background: #121212; font-family: -apple-system, "Hiragino Sans", "Yu Gothic UI", "Segoe UI", sans-serif; display: flex; justify-content: center; padding: 24px 16px; box-sizing: border-box; }
  .panel { width: 340px; max-width: 100%; background: #232323; border: 1px solid #3a3a3a; border-radius: 6px; overflow: hidden; align-self: flex-start; }
  .tabs { display: flex; background: #1b1b1b; border-bottom: 1px solid #333; }
  .tab { padding: 8px 14px; color: #8d8d8d; font-size: 12px; }
  .tab.active { color: #fff; border-bottom: 2px solid #2d6ee0; }
  .body { padding: 4px 14px 14px; }
  .note { color: #777; font-size: 11px; text-align: center; padding: 8px; border-top: 1px solid #2f2f2f; }
</style>
</head>
<body>
<div class="panel">
  <div class="tabs"><div class="tab">カット</div><div class="tab">SRT</div><div class="tab active">送る</div></div>
  <div class="body"><div id="send-youtube"></div></div>
  <div class="note">プレビュー: Google/YouTube は模擬です（実際には送信されません）</div>
</div>
<script>
(function () {
  var defs = {${registry}};
  var cache = {};
  function req(id) {
    if (cache[id]) return cache[id].exports;
    var m = { exports: {} };
    cache[id] = m;
    defs[id](m, m.exports, req);
    return m.exports;
  }
  var fake = req("./fake-google");
  var google = fake.createFakeGoogle({ pendingPolls: 2, interval: 1, channelTitle: "マイチャンネル", videoId: "Xk3pQ9aLm2E" });
  var delay = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var slowFetch = async function (url, init) {
    await delay(init && init.method === "PUT" ? 350 : 120);
    return google.fetch(url, init);
  };
  var secure = fake.memoryStorage();
  var adapters = {
    localStorageAdapter: {
      get: async function (k) { return sessionStorage.getItem(k); },
      set: async function (k, v) { sessionStorage.setItem(k, v); },
      remove: async function (k) { sessionStorage.removeItem(k); }
    },
    secureStorageAdapter: secure,
    openExternal: async function (url) { console.log("openExternal", url); },
    copyText: async function (t) {
      try { await navigator.clipboard.writeText(t); } catch (e) {}
      window.__copied = t;
      return true;
    },
    loadBundledClientConfig: async function () { return { clientId: "preview.apps.googleusercontent.com", clientSecret: "preview" }; },
    pickVideoFile: async function () { return fake.memoryFile(48 * 1024 * 1024, "0924_本編_書き出し.mp4"); },
    fileSourceFromPath: async function () { return fake.memoryFile(48 * 1024 * 1024, "0924_本編_書き出し.mp4"); }
  };
  var send = req("./send-tab-youtube");
  window.__ui = send.mountYouTubeSend(document.getElementById("send-youtube"), {
    adapters: adapters,
    fetch: slowFetch,
    getVideoFile: async function () { return "/Users/you/Movies/0924_本編_書き出し.mp4"; },
    getDefaultTitle: async function () { return "0924_本編"; }
  });
})();
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(__dirname, "preview.html"), html);
console.log("wrote", path.join(__dirname, "preview.html"));
