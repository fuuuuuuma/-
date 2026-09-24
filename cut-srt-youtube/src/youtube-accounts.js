"use strict";

// 連携済みYouTubeアカウント（チャンネル）の保存と、アクセストークンの取得。
// アカウント一覧と選択中のIDは通常ストレージ、リフレッシュトークンはセキュアストレージに保存する。

const { refreshAccessToken, OAuthError } = require("./youtube-oauth");

const CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const KEY_ACCOUNTS = "cutsrt.youtube.accounts";
const KEY_SELECTED = "cutsrt.youtube.selected";
const tokenKey = (channelId) => "cutsrt.youtube.token." + channelId;

class AccountStore {
  /**
   * @param {object} deps
   * @param {Function} deps.fetch
   * @param {{get,set,remove}} deps.storage       アカウント一覧など（非機密）
   * @param {{get,set,remove}} deps.secureStorage リフレッシュトークン
   * @param {{clientId:string, clientSecret:string}} deps.client
   */
  constructor({ fetch, storage, secureStorage, client, now = () => Date.now() }) {
    this.fetch = fetch;
    this.storage = storage;
    this.secureStorage = secureStorage;
    this.client = client;
    this.now = now;
  }

  async list() {
    const raw = await this.storage.get(KEY_ACCOUNTS);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  async getSelectedId() {
    const accounts = await this.list();
    const selected = await this.storage.get(KEY_SELECTED);
    if (selected && accounts.some((a) => a.channelId === selected)) return selected;
    return accounts.length ? accounts[0].channelId : null;
  }

  async select(channelId) {
    const accounts = await this.list();
    if (!accounts.some((a) => a.channelId === channelId)) {
      throw new Error("未登録のアカウントです: " + channelId);
    }
    await this.storage.set(KEY_SELECTED, channelId);
  }

  /** デバイスフローで得たトークンからチャンネル情報を取得して登録し、選択状態にする */
  async addFromToken(token) {
    const channel = await this.fetchMyChannel(token.accessToken);
    const account = {
      channelId: channel.id,
      title: channel.snippet.title,
      thumbnailUrl: pickThumbnail(channel.snippet.thumbnails),
      addedAt: new Date(this.now()).toISOString(),
    };
    const accounts = (await this.list()).filter((a) => a.channelId !== account.channelId);
    accounts.push(account);
    await this.storage.set(KEY_ACCOUNTS, JSON.stringify(accounts));
    await this.secureStorage.set(tokenKey(account.channelId), JSON.stringify(token));
    await this.storage.set(KEY_SELECTED, account.channelId);
    return account;
  }

  async remove(channelId) {
    const saved = await this.readToken(channelId);
    if (saved && saved.refreshToken) {
      // 取り消しに失敗してもローカルからは消す
      try {
        await this.fetch(REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "token=" + encodeURIComponent(saved.refreshToken),
        });
      } catch (e) {
        /* オフライン等は無視 */
      }
    }
    const accounts = (await this.list()).filter((a) => a.channelId !== channelId);
    await this.storage.set(KEY_ACCOUNTS, JSON.stringify(accounts));
    await this.secureStorage.remove(tokenKey(channelId));
    if ((await this.storage.get(KEY_SELECTED)) === channelId) {
      if (accounts.length) await this.storage.set(KEY_SELECTED, accounts[0].channelId);
      else await this.storage.remove(KEY_SELECTED);
    }
  }

  async readToken(channelId) {
    const raw = await this.secureStorage.get(tokenKey(channelId));
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  /** 有効なアクセストークンを返す（期限切れなら自動で更新して保存） */
  async getAccessToken(channelId, { forceRefresh = false } = {}) {
    const saved = await this.readToken(channelId);
    if (!saved) throw new OAuthError("not_connected", "このアカウントは再ログインが必要です");
    if (!forceRefresh && saved.accessToken && saved.expiresAt > this.now()) {
      return saved.accessToken;
    }
    if (!saved.refreshToken) throw new OAuthError("not_connected", "このアカウントは再ログインが必要です");
    let fresh;
    try {
      fresh = await refreshAccessToken({
        fetch: this.fetch,
        clientId: this.client.clientId,
        clientSecret: this.client.clientSecret,
        refreshToken: saved.refreshToken,
        now: this.now,
      });
    } catch (e) {
      if (e.code === "invalid_grant") {
        throw new OAuthError("reauth_required", "ログインの有効期限が切れました。アカウントを追加し直してください");
      }
      throw e;
    }
    await this.secureStorage.set(tokenKey(channelId), JSON.stringify(fresh));
    return fresh.accessToken;
  }

  async fetchMyChannel(accessToken) {
    const res = await this.fetch(CHANNELS_URL, {
      headers: { Authorization: "Bearer " + accessToken },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = body.error && body.error.message;
      throw new Error("チャンネル情報を取得できませんでした" + (msg ? ": " + msg : ""));
    }
    if (!body.items || !body.items.length) {
      throw new Error("このGoogleアカウントにはYouTubeチャンネルがありません");
    }
    return body.items[0];
  }
}

function pickThumbnail(thumbnails) {
  if (!thumbnails) return "";
  const t = thumbnails.default || thumbnails.medium || thumbnails.high;
  return t ? t.url : "";
}

module.exports = { AccountStore, KEY_ACCOUNTS, KEY_SELECTED, tokenKey };
