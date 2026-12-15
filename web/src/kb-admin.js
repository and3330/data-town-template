// 中央知識庫管理後台。
// - 申請通行碼：不用登入。通行碼在你的瀏覽器裡產生，只把它的 sha256 指紋送出去；畫面顯示一次，關掉就看不到。
// - 管理：要登入、而且要通過兩步驟驗證（TOTP），並且在 panel_admins 名單裡。
import { callFn, esc, fmt, supabase } from "./supabase.js";

const app = document.getElementById("app");
const who = document.getElementById("who");
const SCOPES = ["read", "write", "admin"];
let tab = "requests";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function newToken() {
  const token = "kb_" + b64url(crypto.getRandomValues(new Uint8Array(32)));
  const sha = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return { token, sha };
}
const err = (e) => `<p class="warn">${esc(e?.message ?? e)}</p>`;

function requestForm() {
  return `<section class="card"><h3>幫 AI 申請通行碼</h3>
    <p class="muted">給 Grok Bot 或其他 AI 用。通行碼在這台電腦產生，只送出指紋；老闆核准後才能用。</p>
    <div class="row"><input id="rq-name" placeholder="AI 名字，例如 grok-bot"><input id="rq-purpose" placeholder="用途" style="flex:1"><button class="primary" id="rq-go">產生並申請</button></div>
    <div id="rq-out"></div></section>`;
}
function bindRequest() {
  app.querySelector("#rq-go").onclick = async () => {
    const out = app.querySelector("#rq-out");
    try {
      const { token, sha } = await newToken();
      const r = await callFn("kb-admin", { action: "request", name: app.querySelector("#rq-name").value, purpose: app.querySelector("#rq-purpose").value, sha256: sha });
      if (r.ok === false) throw new Error(r.error);
      out.innerHTML = `<p>已送出申請（指紋 <code>${sha.slice(0, 8)}</code>）。下面這組通行碼<b>只顯示這一次</b>，請馬上貼到那個 AI 的連線設定裡，不要貼到聊天或文件。</p>
        <div class="row"><input id="tok" readonly value="${esc(token)}" style="flex:1;font-family:monospace"><button id="cp">複製</button></div>`;
      out.querySelector("#cp").onclick = () => navigator.clipboard.writeText(token);
    } catch (e) { out.innerHTML = err(e); }
  };
}

async function loginView(note = "") {
  app.innerHTML = `${requestForm()}<section class="card"><h3>管理員登入</h3>${note}
    <div class="row"><input id="em" type="email" placeholder="管理員 Email" style="flex:1"><button id="go">寄登入連結</button></div><div id="lo"></div></section>`;
  bindRequest();
  app.querySelector("#go").onclick = async () => {
    const { error } = await supabase.auth.signInWithOtp({ email: app.querySelector("#em").value.trim(), options: { shouldCreateUser: false, emailRedirectTo: location.href } });
    app.querySelector("#lo").innerHTML = error ? err(error) : `<p class="muted">已寄出，點信裡的連結回到這頁。</p>`;
  };
}

async function mfaView() {
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const totp = factors?.totp?.find((f) => f.status === "verified");
  if (totp) {
    app.innerHTML = `<section class="card"><h3>兩步驟驗證</h3><p>打開驗證 App，輸入 6 位數字。</p>
      <div class="row"><input id="code" inputmode="numeric" maxlength="6"><button class="primary" id="ok">確認</button></div><div id="mo"></div></section>`;
    app.querySelector("#ok").onclick = async () => {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: totp.id, code: app.querySelector("#code").value.trim() });
      if (error) app.querySelector("#mo").innerHTML = err(error); else main();
    };
    return;
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "kb-admin" });
  if (error) return (app.innerHTML = err(error));
  app.innerHTML = `<section class="card"><h3>第一次登入：設定兩步驟驗證</h3>
    <p>用 Google Authenticator、1Password 之類的 App 掃這個 QR code，再輸入 App 上的 6 位數字。</p>
    <img alt="QR code" src="${data.totp.qr_code}" width="180" height="180" style="background:#fff">
    <div class="row"><input id="code" inputmode="numeric" maxlength="6"><button class="primary" id="ok">完成設定</button></div><div id="mo"></div></section>`;
  app.querySelector("#ok").onclick = async () => {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: data.id, code: app.querySelector("#code").value.trim() });
    if (error) app.querySelector("#mo").innerHTML = err(error); else main();
  };
}

const scopeBoxes = (prefix, cur = ["read"]) => SCOPES.map((s) => `<label><input type="checkbox" data-${prefix}="${s}" ${cur.includes(s) ? "checked" : ""}> ${s}</label>`).join(" ");
const pickScopes = (root, prefix) => [...root.querySelectorAll(`[data-${prefix}]:checked`)].map((x) => x.dataset[prefix]);

function render(d) {
  const tabs = { requests: "申請審核", tokens: "通行碼", connectors: "外部整合", activity: "寫入紀錄和圖譜" };
  const pending = d.requests.filter((r) => r.status === "pending").length;
  let body = "";
  if (tab === "requests") {
    body = requestForm() + d.requests.map((r) => `<div class="card"><div class="row"><b>${esc(r.agent_name)}</b><span class="tag ${r.status === "pending" ? "warn" : r.status === "approved" ? "ok" : "bad"}">${esc(r.status)}</span><span class="muted">指紋 ${esc(r.fingerprint)}｜${fmt(r.created_at)}</span></div>
      <p>${esc(r.purpose)}</p>${r.status === "pending" ? `<div class="row">${scopeBoxes(`s${r.id}`)}<button class="primary" data-approve="${r.id}">核准</button><button data-reject="${r.id}">拒絕</button></div>` : ""}</div>`).join("");
  } else if (tab === "tokens") {
    body = `<section class="card"><h3>發新通行碼</h3><p class="muted">Claude Code 的通行碼建議在自己電腦用 <code>npm run make-token</code> 產生，再把指紋貼來這裡。</p>
      <div class="row"><input id="it-name" placeholder="名字"><input id="it-sha" placeholder="sha256（64 個字）" style="flex:1"></div><div class="row">${scopeBoxes("it")}<button class="primary" id="it-go">登記</button></div></section>` +
      d.tokens.map((t) => `<div class="card"><div class="row"><b>${esc(t.agent_name)}</b><span class="tag ${t.enabled ? "ok" : "bad"}">${t.enabled ? "啟用" : "停用"}</span><span class="muted">指紋 ${esc(t.fingerprint)}｜最後使用 ${fmt(t.last_used_at) || "沒用過"}</span></div>
        <div class="row">${scopeBoxes(`t${t.id}`, t.scopes)}<input data-deny="${t.id}" placeholder="禁用工具（逗號分隔）" value="${esc((t.denied_tools ?? []).join(","))}"><input data-conn="${t.id}" placeholder="外部整合（逗號分隔）" value="${esc((t.connectors ?? []).join(","))}"></div>
        <div class="row"><button data-save="${t.id}">儲存</button><button class="${t.enabled ? "danger" : ""}" data-toggle="${t.id}" data-on="${t.enabled}">${t.enabled ? "停用" : "啟用"}</button></div></div>`).join("");
  } else if (tab === "connectors") {
    body = `<section class="card"><h3>新增或修改外部 MCP</h3><p class="muted">金鑰只存在 Supabase Vault，不會再顯示。網址只能是 https 公開網址。</p>
      <div class="row"><input id="c-slug" placeholder="代號（英文小寫）"><input id="c-name" placeholder="名稱"><input id="c-url" placeholder="https://..." style="flex:1"></div>
      <div class="row"><select id="c-auth"><option value="public">不用金鑰</option><option value="key">要金鑰</option></select><input id="c-header" value="Authorization"><input id="c-prefix" value="Bearer "><input id="c-key" type="password" placeholder="金鑰（選填）"></div>
      <div class="row"><label><input type="checkbox" id="c-write"> 允許會改東西的工具（發文、寄信、刪除、付款…）</label><button class="primary" id="c-go">儲存並測試</button></div>
      <p class="warn">預設只開放查詢類工具。勾了之後，有 write 權限的 AI 能直接叫對方服務改東西，不會經過小鎮的核准。發文服務（例如 Zernio）請用小鎮的發文月曆，不要在這裡打勾。</p></section>` +
      d.connectors.map((c) => `<div class="card"><div class="row"><b>${esc(c.slug)}｜${esc(c.name)}</b><span class="tag ${c.last_error ? "bad" : "ok"}">${c.last_error ? "連不上" : `${c.tool_count ?? 0} 個工具`}</span><span class="muted">${esc(c.url)}${c.has_key ? "｜有金鑰" : ""}</span><span class="tag ${c.allow_write_tools ? "bad" : "ok"}">${c.allow_write_tools ? "會改東西的工具：開" : "只開查詢類工具"}</span></div>
        ${c.last_error ? `<p class="warn">${esc(c.last_error)}</p>` : ""}<button data-test="${esc(c.slug)}">重新測試</button></div>`).join("");
  } else {
    const g = d.graph ?? {};
    body = `<section class="card"><h3>知識圖譜健康</h3><p>卡片 ${g.cards ?? 0}｜關聯 ${g.relations ?? 0}｜實體卡 ${g.entities ?? 0}｜沒有任何關聯的卡 ${(g.orphans ?? []).length}</p>
      ${(g.orphans ?? []).length ? `<p class="muted">孤兒卡：${g.orphans.map((o) => esc(o.slug ?? o)).join("、")}</p>` : ""}
      ${(g.duplicates ?? []).length ? `<p class="warn">可能重複：${g.duplicates.map((x) => esc(JSON.stringify(x))).join("；")}</p>` : ""}
      <p class="muted">存檔：${esc(JSON.stringify(d.archive ?? {}))}</p></section>
      <section class="card"><h3>AI 寫入紀錄</h3><table><tr><th>時間</th><th>誰</th><th>做了什麼</th><th>卡片</th></tr>
      ${d.writes.map((w) => `<tr><td>${fmt(w.created_at)}</td><td>${esc(w.agent_client ?? w.agent_name)}</td><td>${esc(w.action)} ${esc(w.target ?? "")}</td><td>${esc(w.slug ?? "")}</td></tr>`).join("")}</table></section>
      <section class="card"><h3>外部整合呼叫</h3><table>${d.calls.map((c) => `<tr><td>${fmt(c.at)}</td><td>${esc(c.agent_name)}</td><td>${esc(c.slug)}__${esc(c.tool)}</td><td>${c.ok ? "成功" : "失敗"}</td></tr>`).join("")}</table></section>
      <section class="card"><h3>管理稽核</h3><table>${d.audit.map((a) => `<tr><td>${fmt(a.at)}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.target ?? "")}</td></tr>`).join("")}</table></section>`;
  }
  app.innerHTML = `<nav class="row">${Object.entries(tabs).map(([k, v]) => `<button data-tab="${k}" class="${k === tab ? "primary" : ""}">${v}${k === "requests" && pending ? `（${pending}）` : ""}</button>`).join("")}<button id="out">登出</button></nav>${body}`;
  app.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; render(d); }));
  app.querySelector("#out").onclick = async () => { await supabase.auth.signOut(); loginView(); };
  if (tab === "requests") bindRequest();
  const act = (body) => callFn("kb-admin", body).then(main).catch((e) => alert(e.message));
  app.querySelectorAll("[data-approve]").forEach((b) => (b.onclick = () => act({ action: "decide_request", id: Number(b.dataset.approve), approve: true, scopes: pickScopes(app, `s${b.dataset.approve}`) })));
  app.querySelectorAll("[data-reject]").forEach((b) => (b.onclick = () => act({ action: "decide_request", id: Number(b.dataset.reject), approve: false })));
  app.querySelector("#it-go")?.addEventListener("click", () => act({ action: "issue_token", name: app.querySelector("#it-name").value, sha256: app.querySelector("#it-sha").value.trim(), scopes: pickScopes(app, "it") }));
  const list = (v) => v.split(",").map((s) => s.trim()).filter(Boolean);
  app.querySelectorAll("[data-save]").forEach((b) => (b.onclick = () => { const id = b.dataset.save; act({ action: "update_token", id: Number(id), scopes: pickScopes(app, `t${id}`),
    denied_tools: list(app.querySelector(`[data-deny="${id}"]`).value), connectors: list(app.querySelector(`[data-conn="${id}"]`).value) }); }));
  app.querySelectorAll("[data-toggle]").forEach((b) => (b.onclick = () => act({ action: "update_token", id: Number(b.dataset.toggle), enabled: b.dataset.on !== "true" })));
  app.querySelector("#c-go")?.addEventListener("click", () => act({ action: "save_connector", slug: app.querySelector("#c-slug").value.trim(), name: app.querySelector("#c-name").value,
    url: app.querySelector("#c-url").value.trim(), auth_type: app.querySelector("#c-auth").value, header_name: app.querySelector("#c-header").value, header_prefix: app.querySelector("#c-prefix").value,
    key: app.querySelector("#c-key").value || undefined, allow_write_tools: app.querySelector("#c-write").checked }));
  app.querySelectorAll("[data-test]").forEach((b) => (b.onclick = () => act({ action: "test_connector", slug: b.dataset.test })));
}

async function main() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return loginView();
  who.textContent = session.user.email ?? "";
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel !== "aal2") return mfaView();
  try { render(await callFn("kb-admin", { action: "overview" })); }
  catch (e) { loginView(`<p class="warn">${esc(e.message)}（要先把你的帳號加進 panel_admins，CLAUDE.md 第 7 部分有寫）</p>`); }
}
supabase.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_IN") main(); });
main();
