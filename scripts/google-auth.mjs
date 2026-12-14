#!/usr/bin/env node
// 取得 Google 雲端硬碟授權（只要 drive.file：只能碰這個 App 自己建立的檔案，看不到你其他檔案）。
//   node scripts/google-auth.mjs <從 Google Cloud 下載的 client_secret_xxx.json 路徑>
// 會開瀏覽器請你登入 Google 並同意，拿到的 refresh token 直接寫進 .secrets/edge-secrets.env，
// 畫面上只印指紋。之後用 npx supabase secrets set --env-file .secrets/edge-secrets.env 一次設好。
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fingerprint, setEdgeSecret } from "./_lib.mjs";

const file = process.argv[2];
if (!file) {
  console.error("用法：node scripts/google-auth.mjs <client_secret_xxx.json>（Google Cloud › API 和服務 › 憑證 › 建立 OAuth 用戶端 ID › 電腦版應用程式 › 下載 JSON）");
  process.exit(1);
}
const json = JSON.parse(readFileSync(file, "utf8"));
const c = json.installed ?? json.web;
if (!c?.client_id || !c?.client_secret) { console.error("這個 JSON 不是 OAuth 用戶端檔案"); process.exit(1); }

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(16).toString("hex");

const server = createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", "http://127.0.0.1");
  if (u.pathname !== "/callback") { res.writeHead(404).end(); return; }
  const done = (msg) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<p style="font-size:20px">${msg}</p>`); server.close(); };
  if (u.searchParams.get("state") !== state) return done("狀態碼不對，請重跑一次。");
  const code = u.searchParams.get("code");
  if (!code) return done(`Google 沒有給授權碼（${u.searchParams.get("error") ?? "未知"}）。`);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier }),
  });
  const body = await r.json().catch(() => ({}));
  if (!body.refresh_token) {
    console.error(`沒拿到 refresh token（${body.error ?? r.status}）。到 Google 帳戶 › 安全性 › 第三方存取權 移除這個 App 後重跑。`);
    return done("沒拿到授權，請看終端機的說明。");
  }
  setEdgeSecret("GOOGLE_CLIENT_ID", c.client_id);
  setEdgeSecret("GOOGLE_CLIENT_SECRET", c.client_secret);
  setEdgeSecret("GOOGLE_REFRESH_TOKEN", body.refresh_token);
  console.log("已寫進 .secrets/edge-secrets.env：GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET、GOOGLE_REFRESH_TOKEN");
  console.log(`refresh token 指紋：${fingerprint(body.refresh_token).slice(0, 16)}…`);
  console.log("提醒：Google Cloud 的 OAuth 同意畫面要設成「正式版（In production）」，不然 7 天後授權會失效。");
  done("完成！可以關掉這個分頁，回到終端機。");
});

let redirect = "";
server.listen(0, "127.0.0.1", () => {
  redirect = `http://127.0.0.1:${server.address().port}/callback`;
  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: c.client_id, redirect_uri: redirect, response_type: "code", access_type: "offline", prompt: "consent",
    scope: "https://www.googleapis.com/auth/drive.file", state, code_challenge: challenge, code_challenge_method: "S256",
  });
  console.log("正在開瀏覽器，請用要放「中央知識庫」的那個 Google 帳號登入並同意。沒自動開的話，複製這個網址到瀏覽器：");
  console.log(url);
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try { spawn(opener, args, { stdio: "ignore", detached: true }).unref(); } catch { /* 自己開 */ }
});
