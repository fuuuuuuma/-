"use strict";

// UXP（Premiere Pro パネル）向けのアダプター。
// コアロジック（oauth / accounts / uploader）はこれらを注入して使うので、Node やブラウザでもテストできる。

function uxp() {
  return require("uxp");
}

/** 非機密データ用（アカウント一覧・選択中ID） */
const localStorageAdapter = {
  async get(key) {
    return window.localStorage.getItem(key);
  },
  async set(key, value) {
    window.localStorage.setItem(key, value);
  },
  async remove(key) {
    window.localStorage.removeItem(key);
  },
};

/** リフレッシュトークン用。UXP の secureStorage（OSのキーチェーン等で暗号化）を使う */
const secureStorageAdapter = {
  async get(key) {
    let value;
    try {
      value = await uxp().storage.secureStorage.getItem(key);
    } catch (e) {
      return null; // 未保存のキー
    }
    if (value == null) return null;
    if (typeof value === "string") return value;
    return new TextDecoder().decode(value);
  },
  async set(key, value) {
    await uxp().storage.secureStorage.setItem(key, value);
  },
  async remove(key) {
    try {
      await uxp().storage.secureStorage.removeItem(key);
    } catch (e) {
      /* 未保存のキー */
    }
  },
};

async function openExternal(url) {
  // manifest の requiredPermissions.launchProcess に https と該当ドメインが必要
  await uxp().shell.openExternal(url, "Googleの認証ページ / YouTubeを開きます");
}

async function copyText(text) {
  const clip = typeof navigator !== "undefined" && navigator.clipboard;
  if (!clip) return false;
  try {
    if (clip.setContent) await clip.setContent({ "text/plain": text });
    else await clip.writeText(text);
    return true;
  } catch (e) {
    return false;
  }
}

/** プラグインフォルダ同梱の youtube-client.json（配布時に作者が入れる）を読む */
async function loadBundledClientConfig() {
  try {
    const folder = await uxp().storage.localFileSystem.getPluginFolder();
    const entry = await folder.getEntry("youtube-client.json");
    const text = await entry.read();
    const json = JSON.parse(text);
    // Google Cloud からダウンロードした JSON（{"installed": {...}}）でもそのまま使えるようにする
    const c = json.installed || json.web || json;
    if (c.client_id || c.clientId) {
      return { clientId: c.client_id || c.clientId, clientSecret: c.client_secret || c.clientSecret };
    }
  } catch (e) {
    /* 同梱されていない */
  }
  return null;
}

const VIDEO_TYPES = ["mp4", "mov", "m4v", "webm", "mkv", "avi", "mxf"];

async function pickVideoFile() {
  const entry = await uxp().storage.localFileSystem.getFileForOpening({ types: VIDEO_TYPES });
  if (!entry) return null;
  return fileSourceFromEntry(entry);
}

/** ネイティブパス（Cut&SRT の書き出し先など）からファイルソースを作る */
async function fileSourceFromPath(nativePath) {
  const url = toFileUrl(nativePath);
  const entry = await uxp().storage.localFileSystem.getEntryWithUrl(url);
  return fileSourceFromEntry(entry);
}

/**
 * File エントリを uploader が求める {name,size,readChunk} に変換する。
 * 大きな動画でもメモリを食わないよう fs.open/read で必要な範囲だけ読む。
 * fs が使えない環境では丸ごと読み込んでから切り出す。
 */
async function fileSourceFromEntry(entry) {
  const nativePath = entry.nativePath;
  let size = null;
  let fs = null;
  try {
    fs = require("fs");
  } catch (e) {
    fs = null;
  }
  const candidates = nativePath ? [nativePath, toFileUrl(nativePath)] : [];

  if (fs && fs.open && fs.read && fs.lstat) {
    for (const p of candidates) {
      try {
        const stat = await fs.lstat(p);
        size = stat.size;
        // この書式のパスで実際に開けるか先に確かめる
        await fs.close(await fs.open(p, "r"));
        return {
          name: entry.name,
          size,
          async readChunk(start, end) {
            const length = end - start;
            const fd = await fs.open(p, "r");
            try {
              const buffer = new ArrayBuffer(length);
              const result = await fs.read(fd, buffer, 0, length, start);
              const bytesRead = result && typeof result.bytesRead === "number" ? result.bytesRead : length;
              return bytesRead === length ? buffer : buffer.slice(0, bytesRead);
            } finally {
              await fs.close(fd);
            }
          },
        };
      } catch (e) {
        /* 次の書式のパスで試す */
      }
    }
  }

  // フォールバック: 丸ごと読み込み
  const formats = uxp().storage.formats;
  let whole = null;
  const load = async () => {
    if (!whole) whole = await entry.read({ format: formats.binary });
    return whole;
  };
  const data = await load();
  return {
    name: entry.name,
    size: data.byteLength,
    async readChunk(start, end) {
      return (await load()).slice(start, end);
    },
  };
}

function toFileUrl(nativePath) {
  if (/^file:/i.test(nativePath)) return nativePath;
  const p = String(nativePath).replace(/\\/g, "/");
  return /^[A-Za-z]:\//.test(p) ? "file:/" + p : "file:" + p;
}

module.exports = {
  localStorageAdapter,
  secureStorageAdapter,
  openExternal,
  copyText,
  loadBundledClientConfig,
  pickVideoFile,
  fileSourceFromPath,
  fileSourceFromEntry,
  toFileUrl,
};
