#!/usr/bin/env node
// 產生一組中央知識庫通行碼（給 Claude Code、Grok Bot 用）。
//   node scripts/make-token.mjs claude-code          → 存到 .secrets/claude-code.token
//   node scripts/make-token.mjs grok-bot --copy      → 另外複製到剪貼簿，方便貼到 Grok
// 畫面上只會印「指紋」（sha256），通行碼本身不會出現在畫面、程式或 git 裡。
// 資料庫也只存指紋。Grok Bot 這類 AI 的指紋，請 Claude Code 用 register_token 登記（不用寫 SQL）；
// 第一把（學員本人的 Claude Code）照 CLAUDE.md 第 4 部分用 SQL 登記。Grok Bot 的名稱請用 grok 開頭。
import { randomBytes } from "node:crypto";
import { copyToClipboard, fingerprint, readSecret, writeSecret } from "./_lib.mjs";

const name = (process.argv[2] ?? "").toLowerCase();
const copy = process.argv.includes("--copy");
const force = process.argv.includes("--force");
if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(name)) {
  console.error("用法：node scripts/make-token.mjs <名稱> [--copy] [--force]   名稱用小寫英數和 -，例如 claude-code、grok-bot");
  process.exit(1);
}
let token = readSecret(`${name}.token`);
if (token && !force) {
  console.log(`已經有 .secrets/${name}.token，沿用（要換新的加 --force）。`);
} else {
  token = "kb_" + randomBytes(32).toString("base64url");
  writeSecret(`${name}.token`, token);
  console.log(`已產生通行碼，存在 .secrets/${name}.token（只有你的電腦有）。`);
}
console.log(`名稱：${name}`);
console.log(`指紋（sha256）：${fingerprint(token)}`);
if (copy) console.log(copyToClipboard(token) ? "通行碼已複製到剪貼簿，直接貼到要用的地方，貼完就好，不用另外存。" : "這台電腦沒辦法自動複製；請自己用文字編輯器打開 .secrets 裡的檔案複製。");
