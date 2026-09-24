"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { requestDeviceCode, pollForToken } = require("../src/youtube-oauth");
const { AccountStore, KEY_SELECTED, tokenKey } = require("../src/youtube-accounts");
const { uploadUnlisted, buildMetadata, CHUNK_UNIT } = require("../src/youtube-uploader");
const { toFileUrl } = require("../src/uxp-adapters");
const { createFakeGoogle, memoryStorage, memoryFile } = require("./fake-google");

const client = { clientId: "cid.apps.googleusercontent.com", clientSecret: "secret" };
const noSleep = async () => {};

async function connectedStore(google, now = () => 1_000_000) {
  const store = new AccountStore({
    fetch: google.fetch,
    storage: memoryStorage(),
    secureStorage: memoryStorage(),
    client,
    now,
  });
  const code = await requestDeviceCode({ fetch: google.fetch, clientId: client.clientId });
  const token = await pollForToken({ fetch: google.fetch, ...client, deviceCode: code.deviceCode, sleep: noSleep, now });
  await store.addFromToken(token);
  return store;
}

test("デバイスフロー: 許可待ちをポーリングしてトークンを得る", async () => {
  const google = createFakeGoogle({ pendingPolls: 3 });
  const code = await requestDeviceCode({ fetch: google.fetch, clientId: client.clientId });
  assert.equal(code.userCode, "ABCD-EFGH");
  assert.equal(code.verificationUrl, "https://www.google.com/device");
  const waits = [];
  const token = await pollForToken({
    fetch: google.fetch,
    ...client,
    deviceCode: code.deviceCode,
    interval: code.interval,
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(token.refreshToken, "refresh-1");
  assert.equal(waits.length, 4);
  assert.ok(waits.every((ms) => ms === 5000));
});

test("デバイスフロー: 拒否されたらエラー", async () => {
  const google = createFakeGoogle({ deny: true });
  await assert.rejects(
    pollForToken({ fetch: google.fetch, ...client, deviceCode: "dev-123", sleep: noSleep }),
    (e) => e.code === "access_denied"
  );
});

test("デバイスフロー: キャンセルで中断", async () => {
  const google = createFakeGoogle({ pendingPolls: 100 });
  const signal = { aborted: false };
  let n = 0;
  await assert.rejects(
    pollForToken({
      fetch: google.fetch,
      ...client,
      deviceCode: "dev-123",
      signal,
      sleep: async () => {
        if (++n === 3) signal.aborted = true;
      },
    }),
    (e) => e.code === "cancelled"
  );
});

test("アカウント: 追加すると選択状態になり、解除でトークンを取り消す", async () => {
  const google = createFakeGoogle();
  const store = await connectedStore(google);
  const accounts = await store.list();
  assert.deepEqual(
    accounts.map((a) => [a.channelId, a.title]),
    [["UC_test", "テストチャンネル"]]
  );
  assert.equal(await store.getSelectedId(), "UC_test");
  assert.ok(await store.secureStorage.get(tokenKey("UC_test")));
  // 一覧（非機密ストレージ）にトークンが漏れていない
  assert.ok(!JSON.stringify(store.storage.data).includes("refresh-1"));

  await store.remove("UC_test");
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.getSelectedId(), null);
  assert.equal(await store.storage.get(KEY_SELECTED), null);
  assert.deepEqual(google.state.revoked, ["refresh-1"]);
});

test("アカウント: 期限切れのアクセストークンは自動更新される", async () => {
  const google = createFakeGoogle();
  let t = 1_000_000;
  const store = await connectedStore(google, () => t);
  assert.equal(await store.getAccessToken("UC_test"), "access-1");
  t += 3600 * 1000;
  assert.equal(await store.getAccessToken("UC_test"), "access-2");
  const saved = JSON.parse(await store.secureStorage.get(tokenKey("UC_test")));
  assert.equal(saved.refreshToken, "refresh-1", "リフレッシュトークンは引き継がれる");
});

test("アカウント: リフレッシュトークン失効時は再ログインを促す", async () => {
  const google = createFakeGoogle({ refreshInvalid: true });
  const store = await connectedStore(google);
  await assert.rejects(store.getAccessToken("UC_test", { forceRefresh: true }), (e) => e.code === "reauth_required");
});

test("アップロード: 限定公開で送信しリンクを返す", async () => {
  const google = createFakeGoogle();
  const store = await connectedStore(google);
  const file = memoryFile(CHUNK_UNIT * 5 + 1234);
  const progress = [];
  const result = await uploadUnlisted({
    fetch: google.fetch,
    getAccessToken: (force) => store.getAccessToken("UC_test", { forceRefresh: force }),
    file,
    metadata: { title: "打ち合わせ <確認用>" },
    chunkSize: CHUNK_UNIT * 2,
    onProgress: (p) => progress.push(p.sent),
    sleep: noSleep,
  });
  assert.equal(result.url, "https://youtu.be/vid_abc123");
  assert.equal(result.privacyStatus, "unlisted");
  assert.equal(result.warning, undefined);
  assert.equal(google.state.metadata.status.privacyStatus, "unlisted");
  assert.equal(google.state.metadata.snippet.title, "打ち合わせ ＜確認用＞");
  assert.deepEqual(google.state.chunkSizes, [CHUNK_UNIT * 2, CHUNK_UNIT * 2, CHUNK_UNIT + 1234]);
  assert.equal(progress[progress.length - 1], file.size);
  const init = google.state.calls.find((c) => c.method === "POST" && c.url.includes("/upload/"));
  assert.match(init.url, /uploadType=resumable/);
  assert.equal(init.headers["X-Upload-Content-Type"], "video/mp4");
});

test("アップロード: 503 のあとは受信済み位置から再開する", async () => {
  const google = createFakeGoogle({ failNextChunks: 2 });
  const store = await connectedStore(google);
  const file = memoryFile(CHUNK_UNIT * 8);
  const waits = [];
  const result = await uploadUnlisted({
    fetch: google.fetch,
    getAccessToken: (force) => store.getAccessToken("UC_test", { forceRefresh: force }),
    file,
    chunkSize: CHUNK_UNIT * 4,
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(result.videoId, "vid_abc123");
  assert.deepEqual(waits, [1000, 2000]);
  // 途中から読み直している（0 から読み直していない）
  assert.ok(file.reads.some(([s]) => s !== 0 && s % (CHUNK_UNIT * 4) !== 0));
});

test("アップロード: 途中でアクセストークンが切れても更新して続行", async () => {
  const google = createFakeGoogle({ expireAccessOnce: true });
  const store = await connectedStore(google);
  const result = await uploadUnlisted({
    fetch: google.fetch,
    getAccessToken: (force) => store.getAccessToken("UC_test", { forceRefresh: force }),
    file: memoryFile(CHUNK_UNIT * 3),
    chunkSize: CHUNK_UNIT,
    sleep: noSleep,
  });
  assert.equal(result.videoId, "vid_abc123");
  assert.equal(google.state.refreshCount, 1);
});

test("アップロード: 未審査プロジェクトで非公開になったら警告を付ける", async () => {
  const google = createFakeGoogle({ privacyStatus: "private" });
  const store = await connectedStore(google);
  const result = await uploadUnlisted({
    fetch: google.fetch,
    getAccessToken: () => store.getAccessToken("UC_test"),
    file: memoryFile(1000),
    sleep: noSleep,
  });
  assert.equal(result.privacyStatus, "private");
  assert.match(result.warning, /審査/);
});

test("アップロード: クォータ超過は日本語で知らせる", async () => {
  const google = createFakeGoogle({ quotaExceeded: true });
  const store = await connectedStore(google);
  await assert.rejects(
    uploadUnlisted({
      fetch: google.fetch,
      getAccessToken: () => store.getAccessToken("UC_test"),
      file: memoryFile(1000),
      sleep: noSleep,
    }),
    (e) => e.code === "quotaExceeded" && /上限/.test(e.message)
  );
});

test("アップロード: 中止できる", async () => {
  const google = createFakeGoogle();
  const store = await connectedStore(google);
  const signal = { aborted: false };
  await assert.rejects(
    uploadUnlisted({
      fetch: google.fetch,
      getAccessToken: () => store.getAccessToken("UC_test"),
      file: memoryFile(CHUNK_UNIT * 4),
      chunkSize: CHUNK_UNIT,
      signal,
      onProgress: (p) => {
        if (p.sent >= CHUNK_UNIT) signal.aborted = true;
      },
      sleep: noSleep,
    }),
    (e) => e.code === "cancelled"
  );
});

test("メタデータ: タイトル空欄ならファイル名、100文字に切り詰め", () => {
  assert.equal(buildMetadata({ title: "", fileName: "0924_本編.mp4" }).snippet.title, "0924_本編");
  assert.equal(Array.from(buildMetadata({ title: "あ".repeat(150) }).snippet.title).length, 100);
});

test("パス変換: Mac/Windows のネイティブパスを file: URL にする", () => {
  assert.equal(toFileUrl("/Users/me/Movies/a.mp4"), "file:/Users/me/Movies/a.mp4");
  assert.equal(toFileUrl("C:\\Users\\me\\a.mp4"), "file:/C:/Users/me/a.mp4");
});

test("アップロード: ファイルの読み込みエラーは再試行せずに知らせる", async () => {
  const google = createFakeGoogle();
  const store = await connectedStore(google);
  const file = memoryFile(CHUNK_UNIT * 2);
  file.readChunk = async () => {
    throw new Error("ファイルを読めません");
  };
  const waits = [];
  await assert.rejects(
    uploadUnlisted({
      fetch: google.fetch,
      getAccessToken: () => store.getAccessToken("UC_test"),
      file,
      chunkSize: CHUNK_UNIT,
      sleep: async (ms) => waits.push(ms),
    }),
    /ファイルを読めません/
  );
  assert.deepEqual(waits, []);
});
