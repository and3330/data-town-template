#!/usr/bin/env node
// 環境檢查：只看「有沒有」，不印任何金鑰的值。Claude Code 每次開工先跑這支。
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ROOT, SECRETS, publicEnv, readEnvFile } from "./_lib.mjs";

const rows = [];
const add = (ok, item, hint = "") => rows.push({ ok, item, hint });
const has = (cmd, args = ["--version"]) => spawnSync(cmd, args, { stdio: "ignore", shell: process.platform === "win32" }).status === 0;

const [major, minor] = process.versions.node.split(".").map(Number);
add(major > 22 || (major === 22 && minor >= 18), `Node.js ${process.versions.node}`, "需要 22.18 以上：到 nodejs.org 下載 LTS 版");
add(has("git"), "git", "到 git-scm.com 安裝");
add(has("npx"), "npx（跟 Node.js 一起裝）");

const gi = existsSync(join(ROOT, ".gitignore")) ? readFileSync(join(ROOT, ".gitignore"), "utf8") : "";
add(gi.includes(".secrets/") && gi.includes(".env.local"), ".gitignore 擋住 .secrets/ 和 .env.local", "不要刪掉 .gitignore 裡這兩行");

const pub = publicEnv();
for (const k of ["SUPABASE_PROJECT_REF", "SUPABASE_URL", "SUPABASE_ANON_KEY"]) add(!!pub[k], `.env.local 有 ${k}`, "第 2 部分會請你填（這些是公開值）");
if (pub.SUPABASE_URL) add(/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(pub.SUPABASE_URL), "SUPABASE_URL 格式", "應該像 https://abcdefghijklmnopqrst.supabase.co");
const anon = pub.SUPABASE_ANON_KEY ?? "";
if (anon) add(!/service_role|sb_secret_/.test(anon) && !(() => { try { return JSON.parse(Buffer.from(anon.split(".")[1], "base64url").toString()).role === "service_role"; } catch { return false; } })(),
  ".env.local 放的是公開金鑰（anon／publishable），不是 service role", "service role 金鑰絕對不能放這裡");

const sec = readEnvFile(join(SECRETS, "edge-secrets.env"));
add(!!sec.OPENAI_API_KEY, ".secrets/edge-secrets.env 有 OPENAI_API_KEY", "卡片向量（第 3 部分）");
// 選配：沒設也能用，不算沒過。Google 雲端硬碟不用金鑰（第 5 部分用連接器登入）。
const later = [];
const opt = (ok, item, hint) => later.push({ ok, item, hint });
opt(["BUNNY_STORAGE_ZONE", "BUNNY_STORAGE_KEY", "BUNNY_CDN_BASE"].every((k) => !!sec[k]), "Bunny 檔案空間", "選配，可以跳過（第 3 部分的選配段落）");
opt(!!sec.ZERNIO_API_KEY, "Zernio 社群發文", "第 8 部分，可以晚點");
if (["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"].some((k) => !!sec[k])) {
  opt(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"].every((k) => !!sec[k]), "Google 雲端硬碟金鑰（舊版做法，伺服器自動備份）", "三個值要齊，重跑 npm run google-auth；或全部拿掉，改用連接器");
}
for (const t of ["claude-code"]) add(existsSync(join(SECRETS, `${t}.token`)), `.secrets/${t}.token`, "第 4 部分跑 npm run make-token -- claude-code");

const progress = existsSync(join(ROOT, "PROGRESS.md"));
console.log("\n環境檢查（只看有沒有，不顯示內容）\n\n必要：做完這些知識庫就能用");
for (const r of rows) console.log(`${r.ok ? "✓" : "✗"} ${r.item}${r.ok || !r.hint ? "" : `　→ ${r.hint}`}`);
console.log("\n之後再補（選配，沒設不影響知識庫）");
for (const r of later) console.log(`${r.ok ? "✓" : "－"} ${r.item}${r.ok ? "" : `　→ ${r.hint}`}`);
console.log(`\n進度檔 PROGRESS.md：${progress ? "有，照上面勾選的繼續" : "還沒有，從第 1 部分開始"}`);
