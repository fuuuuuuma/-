"use strict";

// テスト用の偽 Google OAuth / YouTube API。fetch と同じ形で呼べる。

function memoryStorage(initial = {}) {
  const data = Object.assign({}, initial);
  return {
    data,
    async get(k) {
      return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null;
    },
    async set(k, v) {
      data[k] = v;
    },
    async remove(k) {
      delete data[k];
    },
  };
}

function response(status, body, headers = {}) {
  const lower = {};
  Object.keys(headers).forEach((k) => (lower[k.toLowerCase()] = headers[k]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => (lower[k.toLowerCase()] === undefined ? null : lower[k.toLowerCase()]) },
    async json() {
      if (body === undefined) throw new Error("no body");
      return body;
    },
  };
}

function parseForm(body) {
  const out = {};
  String(body || "")
    .split("&")
    .filter(Boolean)
    .forEach((pair) => {
      const [k, v] = pair.split("=");
      out[decodeURIComponent(k)] = decodeURIComponent(v || "");
    });
  return out;
}

function createFakeGoogle(opts = {}) {
  const state = {
    pendingPolls: opts.pendingPolls ?? 1,
    privacyStatus: opts.privacyStatus || "unlisted",
    received: 0,
    total: null,
    metadata: null,
    calls: [],
    failNextChunks: opts.failNextChunks || 0, // 5xx を返す回数
    expireAccessOnce: !!opts.expireAccessOnce,
    validAccess: new Set(["access-1"]),
    refreshCount: 0,
    revoked: [],
    chunkSizes: [],
  };

  async function fetch(url, init = {}) {
    const method = init.method || "GET";
    const headers = init.headers || {};
    state.calls.push({ url, method, headers });
    const auth = headers.Authorization || "";
    const token = auth.replace(/^Bearer /, "");

    if (url === "https://oauth2.googleapis.com/device/code") {
      return response(200, {
        device_code: "dev-123",
        user_code: "ABCD-EFGH",
        verification_url: "https://www.google.com/device",
        expires_in: 1800,
        interval: opts.interval || 5,
      });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      const form = parseForm(init.body);
      if (form.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
        if (opts.deny) return response(428, { error: "access_denied" });
        if (state.pendingPolls > 0) {
          state.pendingPolls -= 1;
          return response(428, { error: "authorization_pending" });
        }
        return response(200, { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3599 });
      }
      if (form.grant_type === "refresh_token") {
        if (opts.refreshInvalid) return response(400, { error: "invalid_grant" });
        state.refreshCount += 1;
        const next = "access-" + (state.refreshCount + 1);
        state.validAccess.add(next);
        return response(200, { access_token: next, expires_in: 3599 });
      }
    }
    if (url === "https://oauth2.googleapis.com/revoke") {
      state.revoked.push(parseForm(init.body).token);
      return response(200, {});
    }
    if (url.startsWith("https://www.googleapis.com/youtube/v3/channels")) {
      if (!state.validAccess.has(token)) return response(401, { error: { message: "Invalid Credentials" } });
      return response(200, {
        items: [{ id: "UC_test", snippet: { title: opts.channelTitle || "テストチャンネル", thumbnails: { default: { url: "https://yt3/x.jpg" } } } }],
      });
    }
    if (url.startsWith("https://www.googleapis.com/upload/youtube/v3/videos") && method === "POST") {
      if (!state.validAccess.has(token)) return response(401, { error: { message: "Invalid Credentials" } });
      state.total = Number(headers["X-Upload-Content-Length"]);
      state.metadata = JSON.parse(init.body);
      if (opts.quotaExceeded) {
        return response(403, { error: { message: "quota", errors: [{ reason: "quotaExceeded" }] } });
      }
      return response(200, undefined, { Location: "https://www.googleapis.com/upload/session/xyz" });
    }
    if (url === "https://www.googleapis.com/upload/session/xyz" && method === "PUT") {
      if (state.expireAccessOnce && state.received > 0) {
        state.expireAccessOnce = false;
        state.validAccess.delete(token);
      }
      if (!state.validAccess.has(token)) return response(401, { error: { message: "Invalid Credentials" } });
      const range = headers["Content-Range"];
      const rangeHeader = () => (state.received > 0 ? { Range: "bytes=0-" + (state.received - 1) } : {});
      if (/^bytes \*\//.test(range)) {
        if (state.received >= state.total) return done();
        return response(308, undefined, rangeHeader());
      }
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      const start = Number(m[1]);
      const end = Number(m[2]);
      if (state.failNextChunks > 0) {
        // 半分だけ受け取った状態で落ちたことにする
        state.failNextChunks -= 1;
        state.received = start + Math.floor((end - start + 1) / 2 / 262144) * 262144;
        return response(503, {});
      }
      if (start !== state.received) return response(400, { error: { message: "bad offset " + start + " vs " + state.received } });
      const bytes = init.body.byteLength;
      if (bytes !== end - start + 1) return response(400, { error: { message: "length mismatch" } });
      state.chunkSizes.push(bytes);
      state.received = end + 1;
      if (state.received >= state.total) return done();
      return response(308, undefined, rangeHeader());
    }
    return response(404, { error: { message: "unknown " + method + " " + url } });

    function done() {
      return response(200, {
        id: opts.videoId || "vid_abc123",
        snippet: state.metadata.snippet,
        status: { privacyStatus: state.privacyStatus, uploadStatus: "uploaded" },
      });
    }
  }

  return { fetch, state };
}

function memoryFile(size, name = "書き出し.mp4") {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 251;
  return {
    name,
    size,
    reads: [],
    async readChunk(start, end) {
      this.reads.push([start, end]);
      return bytes.slice(start, end).buffer;
    },
  };
}

module.exports = { createFakeGoogle, memoryStorage, memoryFile, response };
