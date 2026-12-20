#!/usr/bin/env node
// 把一個金鑰存進 .secrets/edge-secrets.env（之後用 npx supabase secrets set --env-file 一次送上去）。
// 輸入時畫面不顯示，存好只印指紋。這支要「學員自己」在終端機跑，不要把金鑰貼給 AI。
//   node scripts/set-secret.mjs OPENAI_API_KEY
import { fingerprint, setEdgeSecret } from "./_lib.mjs";

const ALLOWED = ["OPENAI_API_KEY", "BUNNY_STORAGE_ZONE", "BUNNY_STORAGE_KEY", "BUNNY_STORAGE_HOST", "BUNNY_CDN_BASE",
  "GOOGLE_DRIVE_ROOT_NAME", "ZERNIO_API_KEY", "ZERNIO_API_BASE", "ZERNIO_DRY_RUN"];
const key = process.argv[2];
if (!ALLOWED.includes(key)) {
  console.error(`用法：node scripts/set-secret.mjs <名稱>\n可以設的名稱：${ALLOWED.join("、")}\n（Google 雲端硬碟不用金鑰：照 CLAUDE.md 第 5 部分用連接器登入）`);
  process.exit(1);
}
if (!process.stdin.isTTY) { console.error("請在自己的終端機視窗直接執行，才能隱藏輸入。"); process.exit(1); }

process.stdout.write(`請貼上 ${key} 然後按 Enter（畫面不會顯示）：`);
const stdin = process.stdin;
stdin.setRawMode(true); stdin.resume(); stdin.setEncoding("utf8");
let value = "";
stdin.on("data", (ch) => {
  for (const c of ch) {
    if (c === "\r" || c === "\n") {
      stdin.setRawMode(false); stdin.pause(); process.stdout.write("\n");
      value = value.trim();
      if (!value) { console.error("沒有輸入，什麼都沒存。"); process.exit(1); }
      if (/\s/.test(value)) { console.error("值裡面有空白，應該是貼錯了，什麼都沒存。"); process.exit(1); }
      setEdgeSecret(key, value);
      console.log(`已存進 .secrets/edge-secrets.env：${key}（指紋 ${fingerprint(value).slice(0, 8)}，長度 ${value.length}）`);
      process.exit(0);
    } else if (c === "\u0003") { process.stdout.write("\n"); process.exit(130); }
    else if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
    else value += c;
  }
});
