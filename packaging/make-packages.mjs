#!/usr/bin/env node
// Cut&SRT の配布パッケージ（Mac用 / Windows用）をデスクトップに作る。
//
//   node packaging/make-packages.mjs --plugin <Cut&SRTのプラグインフォルダ>  [--client youtube-client.json]
//   node packaging/make-packages.mjs --ccx <UXP Developer Tool で作った .ccx> [--client youtube-client.json]
//
// オプション:
//   --client <json>   Google Cloud の OAuth クライアント JSON。同梱すると利用者はクライアントIDの入力が不要
//   --name <名前>     パッケージ名（既定: Cut&SRT）
//   --out <フォルダ>  出力先（既定: デスクトップ）
//
// 出力:
//   <出力先>/Cut&SRT_配布パッケージ/
//     Cut&SRT_Mac/      導入ガイド.html + Cut&SRT.ccx
//     Cut&SRT_Windows/  導入ガイド.html + Cut&SRT.ccx
//     Cut&SRT_Mac.zip / Cut&SRT_Windows.zip   ← これを利用者に渡す

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createZip, readZip } from "./zip.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = path.join(here, "templates", "導入ガイド.template.html");
const IMAGE_PATH = path.join(here, "templates", "send-tab-youtube.png");
const CLIENT_FILE = "youtube-client.json";
const SKIP = new Set(["node_modules", ".git", ".DS_Store", "Thumbs.db"]);

function parseArgs(argv) {
  const args = { name: "Cut&SRT" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`${a} の値がありません`);
      return argv[++i];
    };
    if (a === "--plugin") args.plugin = next();
    else if (a === "--ccx") args.ccx = next();
    else if (a === "--client") args.client = next();
    else if (a === "--name") args.name = next();
    else if (a === "--out") args.out = next();
    else if (a === "-h" || a === "--help") args.help = true;
    else fail("不明なオプション: " + a);
  }
  return args;
}

function fail(msg) {
  console.error("エラー: " + msg);
  process.exit(1);
}

function defaultOutDir() {
  const home = os.homedir();
  const candidates = [path.join(home, "Desktop"), path.join(home, "OneDrive", "Desktop"), path.join(home, "OneDrive", "デスクトップ")];
  return candidates.find((p) => fs.existsSync(p)) || process.cwd();
}

function readClientJson(file) {
  let json;
  try {
    json = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    fail(`${file} を JSON として読めません: ${e.message}`);
  }
  const c = json.installed || json.web || json;
  const clientId = c.client_id || c.clientId;
  const clientSecret = c.client_secret || c.clientSecret;
  if (!clientId || !clientSecret) fail(`${file} に client_id / client_secret がありません`);
  // 利用者に配るものなので必要な2項目だけにする
  return Buffer.from(JSON.stringify({ client_id: clientId, client_secret: clientSecret }, null, 2) + "\n");
}

function walk(dir, base = dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(ent.name) || ent.name.startsWith(".")) continue;
    const full = path.join(dir, ent.name);
    const rel = path.relative(base, full).split(path.sep).join("/");
    if (ent.isDirectory()) {
      out.push({ name: rel, dir: true, mode: 0o755 });
      walk(full, base, out);
    } else if (ent.isFile() && !ent.name.endsWith(".ccx")) {
      out.push({ name: rel, data: fs.readFileSync(full), mode: 0o644, mtime: fs.statSync(full).mtime });
    }
  }
  return out;
}

/** プラグインフォルダまたは .ccx から、.ccx に入れるエントリ一覧と manifest を得る */
function collectPluginEntries(args) {
  let entries;
  if (args.plugin) {
    if (!fs.existsSync(path.join(args.plugin, "manifest.json"))) fail(`${args.plugin} に manifest.json がありません`);
    entries = walk(args.plugin);
  } else {
    const zip = readZip(fs.readFileSync(args.ccx));
    entries = zip.map((z) => ({
      name: z.name,
      dir: z.dir,
      // 権限が 000 などの .ccx はインストールに失敗するので、createZip の既定値（644/755）に揃える
      data: z.dir ? undefined : z.read(),
    }));
  }
  const manifestEntry = entries
    .filter((e) => !e.dir && /(^|\/)manifest\.json$/.test(e.name))
    .sort((a, b) => a.name.split("/").length - b.name.split("/").length)[0];
  if (!manifestEntry) fail("manifest.json が見つかりません");
  const root = manifestEntry.name.replace(/manifest\.json$/, "");
  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString("utf8").replace(/^﻿/, ""));
  } catch (e) {
    fail("manifest.json を読めません: " + e.message);
  }
  if (args.client) {
    const clientName = root + CLIENT_FILE;
    entries = entries.filter((e) => e.name !== clientName);
    entries.push({ name: clientName, data: readClientJson(args.client), mode: 0o644 });
  }
  const hasClient = entries.some((e) => e.name === root + CLIENT_FILE);
  return { entries, manifest, hasClient };
}

function checkManifest(manifest) {
  const warnings = [];
  const perms = manifest.requiredPermissions || {};
  const domains = (perms.network && perms.network.domains) || [];
  const needs = ["https://oauth2.googleapis.com", "https://www.googleapis.com"];
  if (domains !== "all" && !needs.every((d) => domains.includes(d))) {
    warnings.push("manifest.json の requiredPermissions.network.domains に Google の通信先がありません（cut-srt-youtube/manifest-permissions.json を参照）");
  }
  if (!perms.launchProcess) warnings.push("manifest.json に launchProcess 権限がありません（ブラウザで Google 認証ページを開けません）");
  if (perms.localFileSystem !== "fullAccess") warnings.push("manifest.json の localFileSystem が fullAccess ではありません（書き出した動画を読めません）");
  return warnings;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderGuide(template, { os: target, hasClient, vars }) {
  let html = template;
  const keep = new Set([target, hasClient ? "client" : "noclient"]);
  for (const tag of ["mac", "win", "client", "noclient"]) {
    const re = new RegExp(`<!--IF:${tag}-->([\\s\\S]*?)<!--/IF:${tag}-->`, "g");
    html = html.replace(re, (_, inner) => (keep.has(tag) ? inner : ""));
  }
  for (const [k, v] of Object.entries(vars)) {
    html = html.split(`{{${k}}}`).join(k.endsWith("_RAW") ? v : escapeHtml(v));
  }
  const left = html.match(/\{\{[A-Z_]+\}\}/);
  if (left) throw new Error("テンプレートに未設定の値があります: " + left[0]);
  return html;
}

function safeFileName(name) {
  return name.replace(/[\\/:*?"<>|]/g, "_");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.plugin && !args.ccx)) {
    const lines = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1);
    const usage = lines.slice(0, lines.findIndex((l) => !l.startsWith("//")));
    console.log(usage.map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(args.help ? 0 : 1);
  }
  if (args.plugin && args.ccx) fail("--plugin と --ccx はどちらか一方だけ指定してください");

  const { entries, manifest, hasClient } = collectPluginEntries(args);
  const warnings = checkManifest(manifest);
  if (!hasClient) warnings.push(`${CLIENT_FILE} が同梱されていません。利用者それぞれが「設定」にクライアントIDを入力する必要があります（--client で同梱できます）`);

  const name = args.name;
  const fileBase = safeFileName(name);
  const version = manifest.version || "";
  const ccxName = `${fileBase}.ccx`;
  const ccx = createZip(entries);
  const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const image = fs.existsSync(IMAGE_PATH) ? "data:image/png;base64," + fs.readFileSync(IMAGE_PATH).toString("base64") : "";
  const buildDate = new Date().toISOString().slice(0, 10);

  const outRoot = path.join(args.out || defaultOutDir(), `${fileBase}_配布パッケージ`);
  fs.mkdirSync(outRoot, { recursive: true });

  const made = [];
  for (const target of [
    { os: "mac", label: "Mac" },
    { os: "win", label: "Windows" },
  ]) {
    const folderName = `${fileBase}_${target.label}`;
    const guide = renderGuide(template, {
      os: target.os,
      hasClient,
      vars: {
        APP_NAME: name,
        VERSION: version ? " v" + version : "",
        BUILD_DATE: buildDate,
        CCX_FILE: ccxName,
        PACKAGE_FOLDER: folderName,
        OS_LABEL: target.label,
        SEND_TAB_IMAGE_RAW: image,
      },
    });
    const folder = path.join(outRoot, folderName);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "導入ガイド.html"), guide);
    fs.writeFileSync(path.join(folder, ccxName), ccx);

    const zipPath = path.join(outRoot, `${folderName}.zip`);
    const now = new Date();
    fs.writeFileSync(
      zipPath,
      createZip([
        { name: folderName, dir: true, mtime: now },
        { name: `${folderName}/導入ガイド.html`, data: Buffer.from(guide), mtime: now },
        { name: `${folderName}/${ccxName}`, data: ccx, mtime: now },
      ])
    );
    made.push(zipPath);
  }

  console.log(`\n✅ ${name} ${version ? "v" + version + " " : ""}の配布パッケージを作りました: ${outRoot}`);
  for (const p of made) console.log("   - " + path.basename(p));
  console.log(`   YouTube連携クライアント: ${hasClient ? "同梱済み" : "未同梱"}`);
  if (warnings.length) {
    console.log("\n⚠️ 確認してください:");
    for (const w of warnings) console.log("   - " + w);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
