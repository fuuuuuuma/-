import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createZip, readZip } from "../zip.mjs";
import { renderGuide } from "../make-packages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const template = fs.readFileSync(path.join(here, "..", "templates", "導入ガイド.template.html"), "utf8");
const vars = {
  APP_NAME: "Cut&SRT",
  VERSION: " v1.0.0",
  BUILD_DATE: "2026-09-24",
  CCX_FILE: "Cut&SRT.ccx",
  PACKAGE_FOLDER: "Cut&SRT_Mac",
  OS_LABEL: "Mac",
  SEND_TAB_IMAGE_RAW: "data:image/png;base64,AAAA",
};

test("zip: 日本語名に UTF-8 フラグと 644/755 を付け、読み戻せる", () => {
  const buf = createZip([
    { name: "pkg", dir: true },
    // NFD（Mac のファイル名に多い）で渡しても NFC で格納される
    { name: "pkg/導入ガイド.html".normalize("NFD"), data: Buffer.from("こんにちは".repeat(50)) },
  ]);
  const entries = readZip(buf);
  assert.deepEqual(
    entries.map((e) => [e.name, e.mode.toString(8)]),
    [
      ["pkg/", "755"],
      ["pkg/導入ガイド.html", "644"],
    ]
  );
  assert.equal(entries[1].read().toString(), "こんにちは".repeat(50));
  // 中央ディレクトリの汎用フラグ（bit 11 = UTF-8）
  const cd = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.equal(buf.readUInt16LE(cd + 8) & 0x0800, 0x0800);
});

test("zip: unzip コマンドで検証できる", { skip: !hasUnzip() }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zip-"));
  const file = path.join(dir, "a.zip");
  fs.writeFileSync(file, createZip([{ name: "a.txt", data: Buffer.from("hello") }]));
  execFileSync("unzip", ["-tq", file]);
});

test("ガイド: Mac 用には Mac の手順だけが入る", () => {
  const html = renderGuide(template, { os: "mac", hasClient: true, vars });
  assert.match(html, /UnifiedPluginInstallerAgent\.app/);
  assert.doesNotMatch(html, /UnifiedPluginInstallerAgent\.exe/);
  assert.doesNotMatch(html, /すべて展開/);
  assert.doesNotMatch(html, /先に「設定」が必要です/);
  assert.doesNotMatch(html, /<!--\/?IF:/);
  assert.match(html, /<title>Cut&amp;SRT 導入ガイド<\/title>/);
});

test("ガイド: Windows 用でクライアント未同梱なら設定手順が入る", () => {
  const html = renderGuide(template, { os: "win", hasClient: false, vars: { ...vars, OS_LABEL: "Windows" } });
  assert.match(html, /UnifiedPluginInstallerAgent\.exe" \/install /);
  assert.doesNotMatch(html, /UnifiedPluginInstallerAgent\.app/);
  assert.match(html, /すべて展開/);
  assert.match(html, /先に「設定」が必要です/);
  assert.doesNotMatch(html, /⌘/);
});

test("ガイド: 値の入れ忘れはエラーにする", () => {
  const { VERSION, ...partial } = vars;
  assert.throws(() => renderGuide(template, { os: "mac", hasClient: true, vars: partial }), /\{\{VERSION\}\}/);
});

function hasUnzip() {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
    return true;
  } catch (e) {
    return false;
  }
}
