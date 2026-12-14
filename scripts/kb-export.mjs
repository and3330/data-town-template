#!/usr/bin/env node
// 把整個中央知識庫匯出成 markdown 資料夾（kb-export/），每張卡一個檔，關聯寫成 [[slug]]，
// 再用 graphify 畫出整個知識圖譜：在 Claude Code 裡打  /graphify kb-export
//   node scripts/kb-export.mjs [通行碼名稱，預設 claude-code]
// 限閱卡不會匯出。kb-export/ 已經在 .gitignore 裡，不會進 git。
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, publicEnv, readSecret } from "./_lib.mjs";

const name = process.argv[2] ?? "claude-code";
const token = readSecret(`${name}.token`);
const url = publicEnv().KNOWLEDGE_MCP_URL;
if (!token || !url) { console.error("需要 .secrets/<名稱>.token 和 .env.local 的 KNOWLEDGE_MCP_URL（第 4 部分會設好）"); process.exit(1); }

let id = 1;
async function rpc(method, params) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "user-agent": "kb-export" },
    body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }) });
  if (!r.ok) throw new Error(`知識庫回 HTTP ${r.status}`);
  const b = await r.json();
  if (b.error) throw new Error(b.error.message);
  return b.result;
}

await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kb-export", version: "1" } });
const out = join(ROOT, "kb-export");
rmSync(out, { recursive: true, force: true });
let after = "", count = 0;
const yamlStr = (s) => JSON.stringify(String(s ?? ""));
while (true) {
  const r = await rpc("tools/call", { name: "export_cards", arguments: { after, limit: 300 } });
  if (r.isError) throw new Error(r.content[0].text);
  const page = JSON.parse(r.content[0].text);
  for (const c of page.cards) {
    const dir = join(out, c.department);
    mkdirSync(dir, { recursive: true });
    const lines = ["---", `slug: ${yamlStr(c.slug)}`, `kind: ${yamlStr(c.kind)}`, `department: ${yamlStr(c.department)}`, `status: ${yamlStr(c.status)}`,
      `tags: [${(c.tags ?? []).map(yamlStr).join(", ")}]`, "---", "", `# ${c.title}`, ""];
    if (c.summary) lines.push(c.summary, "");
    if (c.content) lines.push(c.content, "");
    if (c.relations?.length) { lines.push("## 關聯", ""); for (const rel of c.relations) lines.push(`- ${rel.type}: [[${rel.to}]]`); lines.push(""); }
    writeFileSync(join(dir, `${c.slug.replace(/:/g, "__")}.md`), lines.join("\n"));
    count++;
  }
  if (page.done || !page.next_after) break;
  after = page.next_after;
}
console.log(`匯出 ${count} 張卡到 kb-export/。下一步：在 Claude Code 打  /graphify kb-export`);
