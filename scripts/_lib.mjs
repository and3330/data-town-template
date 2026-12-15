// scripts 共用：讀 .env.local（只放公開的設定）、.secrets/（金鑰，不進 git、不印在畫面上）。
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SECRETS = join(ROOT, ".secrets");

export function readEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith("#")) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

export const publicEnv = () => readEnvFile(join(ROOT, ".env.local"));

export function ensureSecretsDir() {
  if (!existsSync(SECRETS)) mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
  const gi = join(ROOT, ".gitignore");
  if (!existsSync(gi) || !readFileSync(gi, "utf8").split(/\r?\n/).includes(".secrets/")) {
    throw new Error(".gitignore 裡沒有 .secrets/，為了安全先停下來。請把 .secrets/ 加進 .gitignore 再跑一次。");
  }
}

export function writeSecret(name, value) {
  ensureSecretsDir();
  const p = join(SECRETS, name);
  writeFileSync(p, value, { mode: 0o600 }); // 不加換行：直接用 < 檔案 餵給 vercel env add 時，標頭才不會多一個換行
  try { chmodSync(p, 0o600); } catch { /* Windows 沒有權限位元 */ }
  return p;
}

export const readSecret = (name) => {
  const p = join(SECRETS, name);
  return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
};

// 把一行 KEY=value 寫進 .secrets/edge-secrets.env（給 npx supabase secrets set --env-file 用），已存在就換掉
export function setEdgeSecret(key, value) {
  ensureSecretsDir();
  const p = join(SECRETS, "edge-secrets.env");
  const lines = existsSync(p) ? readFileSync(p, "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith(`${key}=`)) : [];
  lines.push(`${key}=${value}`);
  writeFileSync(p, lines.join("\n") + "\n", { mode: 0o600 });
}

export const fingerprint = (s) => createHash("sha256").update(s).digest("hex");

// 複製到剪貼簿（不印在畫面上）。成功回 true。
export function copyToClipboard(text) {
  const tries = process.platform === "darwin" ? [["pbcopy", []]]
    : process.platform === "win32" ? [["clip", []]]
    : [["wl-copy", []], ["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];
  for (const [cmd, args] of tries) {
    const r = spawnSync(cmd, args, { input: text });
    if (r.status === 0) return true;
  }
  return false;
}
