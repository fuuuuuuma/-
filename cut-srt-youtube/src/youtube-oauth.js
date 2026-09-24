"use strict";

// Google OAuth 2.0「テレビと入力が限られたデバイス」フロー。
// UXP パネルはローカルHTTPサーバーを立てられないため、ループバック型ではなく
// デバイスコード型を使う（ユーザーはブラウザで google.com/device にコードを入力する）。

const DEVICE_CODE_URL = "https://oauth2.googleapis.com/device/code";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
// youtube.upload はデバイスフローで許可されていないため、アップロードも可能な youtube スコープを使う
const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube";

class OAuthError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "OAuthError";
    this.code = code;
  }
}

function formEncode(params) {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(params[k]))
    .join("&");
}

async function postForm(fetchImpl, url, params) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formEncode(params),
  });
  let body = {};
  try {
    body = await res.json();
  } catch (e) {
    body = {};
  }
  return { status: res.status, ok: res.ok, body };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * デバイスコードを発行する。
 * 戻り値の userCode / verificationUrl をユーザーに表示する。
 */
async function requestDeviceCode({ fetch: fetchImpl, clientId, scope = YOUTUBE_SCOPE }) {
  const { ok, body } = await postForm(fetchImpl, DEVICE_CODE_URL, {
    client_id: clientId,
    scope,
  });
  if (!ok) {
    throw new OAuthError(body.error || "device_code_failed", body.error_description);
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUrl: body.verification_url || body.verification_uri,
    expiresIn: body.expires_in,
    interval: body.interval || 5,
  };
}

/**
 * ユーザーがブラウザで許可するまでトークンエンドポイントをポーリングする。
 * signal.aborted が true になったら "cancelled" で中断する。
 */
async function pollForToken({
  fetch: fetchImpl,
  clientId,
  clientSecret,
  deviceCode,
  interval = 5,
  expiresIn = 1800,
  now = () => Date.now(),
  sleep = defaultSleep,
  signal,
}) {
  const deadline = now() + expiresIn * 1000;
  let waitSec = interval;
  while (now() < deadline) {
    await sleep(waitSec * 1000);
    if (signal && signal.aborted) throw new OAuthError("cancelled", "認証をキャンセルしました");
    const { ok, body } = await postForm(fetchImpl, TOKEN_URL, {
      client_id: clientId,
      client_secret: clientSecret,
      device_code: deviceCode,
      grant_type: DEVICE_GRANT_TYPE,
    });
    if (ok) return normalizeToken(body, now());
    switch (body.error) {
      case "authorization_pending":
        continue;
      case "slow_down":
        waitSec += 5;
        continue;
      case "access_denied":
        throw new OAuthError("access_denied", "Googleの画面で許可されませんでした");
      case "expired_token":
        throw new OAuthError("expired_token", "コードの有効期限が切れました。もう一度やり直してください");
      default:
        throw new OAuthError(body.error || "token_failed", body.error_description);
    }
  }
  throw new OAuthError("expired_token", "コードの有効期限が切れました。もう一度やり直してください");
}

async function refreshAccessToken({ fetch: fetchImpl, clientId, clientSecret, refreshToken, now = () => Date.now() }) {
  const { ok, body } = await postForm(fetchImpl, TOKEN_URL, {
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (!ok) {
    // invalid_grant = 取り消し済み / 期限切れ（テスト公開中のプロジェクトは7日で失効）
    throw new OAuthError(body.error || "refresh_failed", body.error_description);
  }
  const token = normalizeToken(body, now());
  // リフレッシュ時は refresh_token が返らないことがあるので引き継ぐ
  if (!token.refreshToken) token.refreshToken = refreshToken;
  return token;
}

function normalizeToken(body, issuedAt) {
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    // 期限ぎりぎりで失効しないよう60秒早めに期限切れ扱いにする
    expiresAt: issuedAt + Math.max(0, (body.expires_in || 3600) - 60) * 1000,
    scope: body.scope,
  };
}

module.exports = {
  DEVICE_CODE_URL,
  TOKEN_URL,
  YOUTUBE_SCOPE,
  OAuthError,
  requestDeviceCode,
  pollForToken,
  refreshAccessToken,
};
