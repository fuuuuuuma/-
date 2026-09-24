"use strict";

// YouTube Data API v3 の再開可能アップロードで「限定公開」動画を作り、共有リンクを返す。
// 通信が切れてもサーバー側の受信済み位置から再開する。

const UPLOAD_URL =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=false";
const CHUNK_UNIT = 256 * 1024; // チャンクサイズは 256KiB の倍数である必要がある
const DEFAULT_CHUNK_SIZE = 32 * CHUNK_UNIT; // 8MiB
const RETRYABLE_STATUS = [500, 502, 503, 504];

class UploadError extends Error {
  constructor(code, message, status) {
    super(message || code);
    this.name = "UploadError";
    this.code = code;
    this.status = status;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// YouTube はタイトル・説明の < > を拒否するので全角に置き換える
function sanitizeText(text) {
  return String(text || "").replace(/</g, "＜").replace(/>/g, "＞");
}

function truncateChars(text, max) {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join("") : text;
}

function buildMetadata({ title, description, fileName, categoryId = "22", madeForKids = false }) {
  const fallback = String(fileName || "動画").replace(/\.[^.]+$/, "");
  const cleanTitle = truncateChars(sanitizeText(title).trim() || sanitizeText(fallback), 100);
  return {
    snippet: {
      title: cleanTitle,
      description: truncateChars(sanitizeText(description), 4500),
      categoryId,
    },
    status: {
      privacyStatus: "unlisted",
      selfDeclaredMadeForKids: madeForKids,
    },
  };
}

function parseRangeEnd(rangeHeader) {
  // 例: "bytes=0-8388607" → 8388607
  const m = /bytes=\d+-(\d+)/.exec(rangeHeader || "");
  return m ? parseInt(m[1], 10) : -1;
}

async function readJson(res) {
  try {
    return await res.json();
  } catch (e) {
    return {};
  }
}

function apiError(status, body) {
  const err = (body && body.error) || {};
  const reason = err.errors && err.errors[0] && err.errors[0].reason;
  const friendly = {
    quotaExceeded: "本日のAPI利用上限に達しました。明日もう一度お試しください",
    uploadLimitExceeded: "このチャンネルの1日のアップロード上限に達しました",
    youtubeSignupRequired: "このGoogleアカウントにはYouTubeチャンネルがありません",
    forbidden: "このアカウントではアップロードが許可されていません",
    invalidTitle: "タイトルが不正です",
    invalidDescription: "説明文が不正です",
  }[reason];
  return new UploadError(reason || "http_" + status, friendly || err.message || "アップロードに失敗しました (HTTP " + status + ")", status);
}

/**
 * @param {object} opts
 * @param {Function} opts.fetch
 * @param {(forceRefresh:boolean)=>Promise<string>} opts.getAccessToken
 * @param {{name:string,size:number,mimeType?:string,readChunk:(start:number,end:number)=>Promise<ArrayBuffer|Uint8Array>}} opts.file
 * @param {{title?:string,description?:string}} [opts.metadata]
 * @param {(p:{sent:number,total:number,ratio:number})=>void} [opts.onProgress]
 * @param {{aborted:boolean}} [opts.signal]
 */
async function uploadUnlisted({
  fetch: fetchImpl,
  getAccessToken,
  file,
  metadata = {},
  chunkSize = DEFAULT_CHUNK_SIZE,
  onProgress = () => {},
  signal,
  sleep = defaultSleep,
  maxRetries = 6,
}) {
  if (!file || !file.size) throw new UploadError("empty_file", "アップロードする動画ファイルが見つからないか、空です");
  if (chunkSize % CHUNK_UNIT !== 0) throw new UploadError("bad_chunk", "chunkSize は 256KiB の倍数にしてください");

  const total = file.size;
  const mimeType = file.mimeType || guessMimeType(file.name);
  let accessToken = await getAccessToken(false);

  const checkAbort = () => {
    if (signal && signal.aborted) throw new UploadError("cancelled", "アップロードを中止しました");
  };

  // 1) アップロードセッションを開始
  const body = JSON.stringify(buildMetadata({ ...metadata, fileName: file.name }));
  const startSession = () =>
    fetchImpl(UPLOAD_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + accessToken,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(total),
        "X-Upload-Content-Type": mimeType,
      },
      body,
    });
  let res = await startSession();
  if (res.status === 401) {
    accessToken = await getAccessToken(true);
    res = await startSession();
  }
  if (!res.ok) throw apiError(res.status, await readJson(res));
  const sessionUrl = res.headers.get("Location") || res.headers.get("location");
  if (!sessionUrl) throw new UploadError("no_session", "アップロードセッションを開始できませんでした");

  // 2) チャンクを順に送る
  let offset = 0;
  let retries = 0;
  let authRetried = false;
  onProgress({ sent: 0, total, ratio: 0 });

  const handleProgressResponse = (r) => {
    // 308 = 途中まで受信済み。Range ヘッダーが無ければ何も受け取っていない
    offset = parseRangeEnd(r.headers.get("Range") || r.headers.get("range")) + 1;
    onProgress({ sent: offset, total, ratio: offset / total });
  };

  const queryStatus = async () => {
    const r = await fetchImpl(sessionUrl, {
      method: "PUT",
      headers: { Authorization: "Bearer " + accessToken, "Content-Range": "bytes */" + total },
    });
    return r;
  };

  while (true) {
    checkAbort();
    const end = Math.min(offset + chunkSize, total);
    // ファイルの読み込みエラーは通信エラーと違って再試行しても直らないので、そのまま投げる
    const chunk = offset < total ? await file.readChunk(offset, end) : null;
    let r;
    try {
      if (!chunk) {
        r = await queryStatus();
      } else {
        r = await fetchImpl(sessionUrl, {
          method: "PUT",
          headers: {
            Authorization: "Bearer " + accessToken,
            "Content-Type": mimeType,
            "Content-Range": "bytes " + offset + "-" + (end - 1) + "/" + total,
          },
          body: chunk,
        });
      }
    } catch (networkError) {
      r = null; // 通信エラーはリトライ扱い
    }

    if (r && (r.status === 200 || r.status === 201)) {
      const video = await readJson(r);
      onProgress({ sent: total, total, ratio: 1 });
      return toResult(video);
    }
    if (r && r.status === 308) {
      retries = 0;
      authRetried = false;
      handleProgressResponse(r);
      continue;
    }
    if (r && r.status === 401 && !authRetried) {
      // 長時間のアップロード中にアクセストークンが切れた
      authRetried = true;
      accessToken = await getAccessToken(true);
      continue;
    }
    if (r && (r.status === 404 || r.status === 410)) {
      throw new UploadError("session_expired", "アップロードセッションが期限切れになりました。もう一度お試しください", r.status);
    }
    if (r && RETRYABLE_STATUS.indexOf(r.status) === -1) {
      throw apiError(r.status, await readJson(r));
    }

    // 5xx か通信エラー: 待ってからサーバーの受信済み位置を問い合わせて再開
    retries += 1;
    if (retries > maxRetries) {
      throw new UploadError("network", "通信が不安定なためアップロードできませんでした", r ? r.status : 0);
    }
    await sleep(Math.min(64, Math.pow(2, retries - 1)) * 1000);
    checkAbort();
    try {
      const s = await queryStatus();
      if (s.status === 200 || s.status === 201) {
        const video = await readJson(s);
        onProgress({ sent: total, total, ratio: 1 });
        return toResult(video);
      }
      if (s.status === 308) handleProgressResponse(s);
    } catch (e) {
      /* 次のループでもう一度 */
    }
  }
}

function toResult(video) {
  const id = video && video.id;
  if (!id) throw new UploadError("no_video_id", "アップロードは完了しましたが動画IDを取得できませんでした");
  const privacyStatus = (video.status && video.status.privacyStatus) || "unknown";
  const result = {
    videoId: id,
    url: "https://youtu.be/" + id,
    watchUrl: "https://www.youtube.com/watch?v=" + id,
    studioUrl: "https://studio.youtube.com/video/" + id + "/edit",
    title: video.snippet && video.snippet.title,
    privacyStatus,
  };
  if (privacyStatus !== "unlisted") {
    result.warning =
      "限定公開ではなく「" + privacyStatus + "」になりました。Google Cloud プロジェクトが YouTube API の審査を通過していない可能性があります（導入ガイド参照）";
  }
  return result;
}

function guessMimeType(name) {
  const ext = String(name || "").toLowerCase().split(".").pop();
  return (
    {
      mp4: "video/mp4",
      m4v: "video/x-m4v",
      mov: "video/quicktime",
      webm: "video/webm",
      mkv: "video/x-matroska",
      avi: "video/x-msvideo",
      mxf: "application/mxf",
    }[ext] || "video/*"
  );
}

module.exports = {
  UPLOAD_URL,
  CHUNK_UNIT,
  DEFAULT_CHUNK_SIZE,
  UploadError,
  buildMetadata,
  uploadUnlisted,
  guessMimeType,
};
