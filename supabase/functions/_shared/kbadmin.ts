// 中央知識庫大樓（kb-admin）的請求處理。
//   request：AI 申請通行碼，不用登入（只收名稱、用途、通行碼的 sha256 指紋）。
//   GET ?code=&state=：外部整合「登入授權」完成後，對方把瀏覽器導回這裡。不用登入，靠一次性的 state（15 分鐘內有效）辨認。
//   其他動作：要登入、完成兩步驟驗證（aal2）、在 knowledge.panel_admins 名單裡，而且是小鎮名單裡的老闆（owner）。
// 這裡從頭到尾都不會收到或回傳通行碼原文；外部 MCP 的金鑰只寫進 Vault，不會回傳。
import { verifyUser, type AuthedUser } from "./auth.ts";
import { createMcpClient } from "./mcpclient.ts";
import { authorizeUrl, challengeOf, connectorAuth, discover, exchangeCode, randomToken, registerClient } from "./oauth.ts";
import { bearer, CORS_HEADERS, HttpError, isObj, json, type Obj, safeHttpsUrl, safeMessage } from "./util.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;

export interface KbAdminDeps {
  sql: Sql; supabaseUrl: string; anonKey: string; fetchFn?: typeof fetch;
  userOverride?: AuthedUser; // 測試用
}

const HEX64 = /^[0-9a-f]{64}$/;
const SCOPES = ["read", "write", "admin"];
const ROLES = ["owner", "agent", "viewer"];

function scopesOf(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return fallback;
  const s = [...new Set(v.map(String))];
  if (!s.length || s.some((x) => !SCOPES.includes(x))) throw new HttpError(400, "scopes 只能是 read、write、admin");
  return s;
}
const strList = (v: unknown, max = 50) => (Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))].slice(0, max) : undefined);

export function kbAdminHandler(deps: KbAdminDeps) {
  const sql = deps.sql;

  async function audit(actor: string, action: string, target: string | null, detail: Obj = {}) {
    await sql`insert into knowledge.admin_audit (actor, action, target, detail) values (${actor}, ${action}, ${target}, ${sql.json(detail)})`;
  }

  async function admin(req: Request): Promise<AuthedUser> {
    const user = deps.userOverride ?? await verifyUser(bearer(req), { supabaseUrl: deps.supabaseUrl, anonKey: deps.anonKey, fetchFn: deps.fetchFn });
    if (user.aal !== "aal2") throw new HttpError(403, "請先完成兩步驟驗證（驗證器 App 的 6 位數）再進來");
    const [a] = await sql`select user_id from knowledge.panel_admins where user_id = ${user.id}`;
    if (!a) throw new HttpError(403, "你不在中央知識庫的管理員名單裡");
    // 發通行碼、開外部整合等於能間接發文，所以只有老闆能做（跟核准發文同一條規則）
    const [m] = await sql`select role from public.dashboard_allowlist where user_id = ${user.id}`;
    if (m?.role !== "owner") throw new HttpError(403, "只有老闆（小鎮名單裡的 owner）能管理中央知識庫");
    return user;
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const redirectUri = `${deps.supabaseUrl.replace(/\/$/, "")}/functions/v1/kb-admin`;

  async function testConnector(slug: string) {
    const [c] = await sql`select slug, url, auth_type, header_name, header_prefix, oauth from knowledge.gateway_connectors where slug = ${slug}`;
    if (!c) throw new HttpError(404, "沒有這個整合");
    try {
      const auth = await connectorAuth(sql, c, fetchFn);
      const tools = await createMcpClient({ url: c.url, headerName: auth.headerName, headerValue: auth.headerValue, secrets: auth.secrets }, fetchFn).listTools();
      await sql`update knowledge.gateway_connectors set tools = ${sql.json(tools)}, tools_checked_at = now(), last_error = null, updated_at = now() where slug = ${slug}`;
      return { ok: true, tools: tools.map((t) => t.name) };
    } catch (e) {
      const msg = e instanceof HttpError ? e.message : safeMessage(e);
      await sql`update knowledge.gateway_connectors set last_error = ${msg}, tools_checked_at = now(), updated_at = now() where slug = ${slug}`;
      return { ok: false, error: msg };
    }
  }

  // 登入授權完成：對方把瀏覽器導回來（GET ?code=&state=）。回一個簡單的頁面，請老闆回管理後台。
  async function oauthCallback(req: Request): Promise<Response> {
    const page = (msg: string, status = 200) => new Response(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>外部整合</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:560px;margin:60px auto;padding:0 16px;line-height:1.7">` +
      `<h2>外部整合</h2><p>${msg.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!)}</p>` +
      `<p style="color:#666">可以關掉這個分頁，回到管理後台；後台會自動更新。</p></body>`,
      { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" } });
    const q = new URL(req.url).searchParams;
    const state = q.get("state") ?? "";
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(state)) return page("這個連結無效。", 400);
    const [c] = await sql`select slug, oauth, oauth_pending from knowledge.gateway_connectors where oauth_pending->>'state' = ${state}`;
    const pending = c?.oauth_pending;
    if (!c || !isObj(pending) || !isObj(c.oauth) || typeof pending.created !== "number" || Date.now() - pending.created > 15 * 60_000) {
      return page("這個連結已經失效，請回管理後台重新按「登入授權」。", 400);
    }
    // state 只能用一次：先清掉
    await sql`update knowledge.gateway_connectors set oauth_pending = null, updated_at = now() where slug = ${c.slug}`;
    const code = q.get("code");
    if (!code || q.get("error")) {
      await audit("oauth", "connector.oauth_cancel", c.slug);
      return page("沒有完成授權（取消了，或對方回報失敗）。請回管理後台重新按「登入授權」。", 400);
    }
    try {
      const tokens = await exchangeCode(fetchFn, c.oauth, pending, code);
      await sql`select knowledge.connector_set_key(${c.slug}, ${JSON.stringify(tokens)})`;
      await audit("oauth", "connector.oauth_done", c.slug);
      const r = await testConnector(c.slug);
      return page(r.ok ? `已完成連接，讀到 ${r.tools?.length ?? 0} 個工具。最後一步：在管理後台「通行碼」勾選哪些 AI 能用。` : `授權完成，但讀取工具失敗：${r.error}。請回管理後台按「測試連線」。`);
    } catch (e) {
      return page(e instanceof HttpError ? e.message : "連接失敗，請回管理後台重試。", 400);
    }
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    if (req.method === "GET" && new URL(req.url).searchParams.has("state")) {
      try { return await oauthCallback(req); } catch { return new Response("連接失敗，請回管理後台重試。", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" } }); }
    }
    if (req.method !== "POST") return json(405, { error: "只接受 POST" });
    try {
      const body = await req.json().catch(() => null);
      if (!isObj(body) || typeof body.action !== "string") throw new HttpError(400, "缺少 action");

      // ---- 不用登入：AI 申請通行碼 ----
      if (body.action === "request") {
        const sha = String(body.sha256 ?? "").toLowerCase();
        if (!HEX64.test(sha)) throw new HttpError(400, "只送通行碼的 sha256 指紋（64 位十六進位），不要送通行碼本身");
        const [r] = await sql`select knowledge.request_access(${String(body.name ?? "")}, ${sha}, ${String(body.purpose ?? "")}) as r`;
        return json(r.r.ok ? 200 : 400, r.r);
      }

      const user = await admin(req);
      const actor = user.email ?? user.id;
      const id = Number(body.id);

      switch (body.action) {
        case "overview": {
          const [requests, tokens, connectors, calls, writes, auditRows, graph, archive] = await Promise.all([
            sql`select id, agent_name, purpose, status, created_at, left(token_sha256, 8) as fingerprint
                  from knowledge.agent_requests order by (status = 'pending') desc, created_at desc limit 50`,
            sql`select id, agent_name, role, scopes, denied_tools, connectors, enabled, note, last_used_at, created_at, left(token_sha256, 8) as fingerprint
                  from knowledge.agent_tokens order by enabled desc, agent_name`,
            sql`select c.slug, c.name, c.url, c.auth_type, c.header_name, c.header_prefix, c.enabled, c.allow_write_tools, c.catalog_key,
                       (c.secret_id is not null and coalesce((select length(s.decrypted_secret) from vault.decrypted_secrets s where s.id = c.secret_id), 0) > 0) as has_key,
                       (c.oauth_pending is not null) as login_pending,
                       jsonb_array_length(c.tools) as tool_count, c.tools, c.tools_checked_at, c.last_error,
                       (select count(*)::int from knowledge.agent_tokens t where t.enabled and c.slug = any(t.connectors)) as token_count,
                       (select count(*)::int from knowledge.gateway_calls g where g.slug = c.slug and g.at > now() - interval '7 days') as calls_7d
                  from knowledge.gateway_connectors c order by c.slug`,
            sql`select at, agent_name, client, slug, tool, ok from knowledge.gateway_calls order by at desc limit 50`,
            sql`select created_at, agent_name, agent_client, action, target, slug from knowledge.agent_writes order by created_at desc limit 50`,
            sql`select at, actor, action, target, detail from knowledge.admin_audit order by at desc limit 50`,
            sql`select knowledge.graph_health() as g`,
            sql`select knowledge.archive_status() as a`,
          ]);
          return json(200, { requests, tokens, connectors, calls, writes, audit: auditRows, graph: graph[0].g, archive: archive[0].a });
        }

        case "decide_request": {
          if (!Number.isInteger(id)) throw new HttpError(400, "缺少 id");
          const approve = body.approve === true;
          const [r] = await sql`update knowledge.agent_requests set status = ${approve ? "approved" : "rejected"}, decided_by = ${user.id}, decided_at = now()
                                 where id = ${id} and status = 'pending' returning agent_name, token_sha256`;
          if (!r) throw new HttpError(409, "這筆申請已經處理過了");
          if (approve) {
            const scopes = scopesOf(body.scopes, ["read"]);
            const role = ROLES.includes(String(body.role)) ? String(body.role) : "agent";
            await sql`insert into knowledge.agent_tokens (agent_name, token_sha256, role, scopes, note)
                      values (${r.agent_name}, ${r.token_sha256}, ${role}, ${scopes}, ${`申請 #${id} 核准`})`;
          }
          await audit(actor, approve ? "request.approve" : "request.reject", r.agent_name, { id, scopes: body.scopes ?? null });
          return json(200, { ok: true });
        }

        case "issue_token": {
          // 管理員在自己瀏覽器產生通行碼，這裡只收指紋
          const sha = String(body.sha256 ?? "").toLowerCase();
          if (!HEX64.test(sha)) throw new HttpError(400, "只送通行碼的 sha256 指紋");
          const name = String(body.name ?? "").trim();
          const scopes = scopesOf(body.scopes, ["read"]);
          const role = ROLES.includes(String(body.role)) ? String(body.role) : "agent";
          const [t] = await sql`insert into knowledge.agent_tokens (agent_name, token_sha256, role, scopes, note)
                                values (${name}, ${sha}, ${role}, ${scopes}, ${body.note ? String(body.note) : null}) returning id`;
          await audit(actor, "token.issue", name, { scopes, role });
          return json(200, { ok: true, id: t.id });
        }

        case "update_token": {
          if (!Number.isInteger(id)) throw new HttpError(400, "缺少 id");
          const [cur] = await sql`select * from knowledge.agent_tokens where id = ${id}`;
          if (!cur) throw new HttpError(404, "沒有這組通行碼");
          const enabled = typeof body.enabled === "boolean" ? body.enabled : cur.enabled;
          const scopes = body.scopes === undefined ? cur.scopes : scopesOf(body.scopes, cur.scopes);
          const role = ROLES.includes(String(body.role)) ? String(body.role) : cur.role;
          const denied = strList(body.denied_tools) ?? cur.denied_tools;
          const connectors = strList(body.connectors, 20) ?? cur.connectors;
          await sql`update knowledge.agent_tokens set enabled = ${enabled}, scopes = ${scopes}, role = ${role}, denied_tools = ${denied},
                      connectors = ${connectors}, note = ${body.note === undefined ? cur.note : String(body.note)},
                      disabled_at = case when ${enabled} then null else coalesce(disabled_at, now()) end
                    where id = ${id}`;
          await audit(actor, "token.update", cur.agent_name, { enabled, scopes, role, denied_tools: denied, connectors });
          return json(200, { ok: true });
        }

        case "save_connector": {
          const slug = String(body.slug ?? "");
          if (!/^[a-z][a-z0-9]{1,19}$/.test(slug)) throw new HttpError(400, "代號要 2–20 個小寫英數，英文字母開頭（不能有底線，工具名會變成 代號__工具）");
          const url = safeHttpsUrl(String(body.url ?? "")).toString();
          const authType = ["key", "oauth"].includes(String(body.auth_type)) ? String(body.auth_type) : "public";
          const catalogKey = typeof body.catalog_key === "string" && /^[a-z0-9-]{1,40}$/.test(body.catalog_key) ? body.catalog_key : null;
          const [before] = await sql`select url, auth_type from knowledge.gateway_connectors where slug = ${slug}`;
          const headerName = String(body.header_name ?? "Authorization");
          const headerPrefix = body.header_prefix === undefined ? "Bearer " : String(body.header_prefix);
          const allowWrite = body.allow_write_tools === true; // 會改東西的工具（發文、寄信、刪除…）預設關閉
          await sql`insert into knowledge.gateway_connectors (slug, name, url, auth_type, header_name, header_prefix, enabled, allow_write_tools, catalog_key)
                    values (${slug}, ${String(body.name ?? slug)}, ${url}, ${authType}, ${headerName}, ${headerPrefix}, ${body.enabled !== false}, ${allowWrite}, ${catalogKey})
                    on conflict (slug) do update set name = excluded.name, url = excluded.url, auth_type = excluded.auth_type,
                      header_name = excluded.header_name, header_prefix = excluded.header_prefix, enabled = excluded.enabled,
                      allow_write_tools = excluded.allow_write_tools, catalog_key = coalesce(excluded.catalog_key, knowledge.gateway_connectors.catalog_key), updated_at = now()`;
          // 換了網址或認證方式：舊的金鑰、權杖不能送到新網址，清掉要重新設定
          if (before && (before.url !== url || before.auth_type !== authType)) {
            await sql`update knowledge.gateway_connectors set oauth = null, oauth_pending = null, tools = '[]', updated_at = now() where slug = ${slug}`;
            await sql`select knowledge.connector_set_key(${slug}, '') where exists (select 1 from knowledge.gateway_connectors where slug = ${slug} and secret_id is not null)`;
          }
          if (authType === "key" && typeof body.key === "string" && body.key.trim()) {
            await sql`select knowledge.connector_set_key(${slug}, ${body.key.trim()})`;
          }
          await audit(actor, "connector.save", slug, { url, auth_type: authType, allow_write_tools: allowWrite, key_changed: authType === "key" && typeof body.key === "string" && !!body.key.trim() });
          if (body.enabled === false) return json(200, { ok: true });
          if (authType === "oauth") {
            const [k] = await sql`select knowledge.connector_get_key(${slug}) as k`;
            if (!k?.k) return json(200, { ok: true, needs_login: true });
          }
          return json(200, await testConnector(slug));
        }

        case "connector_enable": {
          const slug = String(body.slug ?? "");
          const r = await sql`update knowledge.gateway_connectors set enabled = ${body.enabled === true}, updated_at = now() where slug = ${slug}`;
          if (!r.count) throw new HttpError(404, "沒有這個整合");
          await audit(actor, body.enabled === true ? "connector.enable" : "connector.disable", slug);
          return json(200, { ok: true });
        }

        case "oauth_start": {
          // 找授權伺服器 → 自動登記 → 產生一次性的 state 和 PKCE → 回傳對方的登入網址，讓瀏覽器開新分頁過去
          const slug = String(body.slug ?? "");
          const [c] = await sql`select slug, url, auth_type from knowledge.gateway_connectors where slug = ${slug}`;
          if (!c) throw new HttpError(404, "沒有這個整合");
          if (c.auth_type !== "oauth") throw new HttpError(400, "這個整合不是「登入授權」型");
          const d = await discover(fetchFn, c.url);
          const client = await registerClient(fetchFn, d, redirectUri);
          const state = randomToken(32), verifier = randomToken(48);
          const oauth = { authorization_endpoint: d.authorization_endpoint, token_endpoint: d.token_endpoint, client_id: client.client_id, scope: d.scope ?? null, resource: d.resource };
          const pending = { state, verifier, client_secret: client.client_secret ?? null, redirect_uri: redirectUri, created: Date.now() };
          await sql`update knowledge.gateway_connectors set oauth = ${sql.json(oauth)}, oauth_pending = ${sql.json(pending)}, updated_at = now() where slug = ${slug}`;
          await audit(actor, "connector.oauth_start", slug);
          return json(200, { authorize_url: authorizeUrl(d, client.client_id, redirectUri, state, await challengeOf(verifier)) });
        }

        case "test_connector": {
          const r = await testConnector(String(body.slug ?? ""));
          await audit(actor, "connector.test", String(body.slug ?? ""), { ok: r.ok });
          return json(200, r);
        }

        default: throw new HttpError(400, "不認得的 action");
      }
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message });
      const code = (e as { code?: string })?.code;
      if (code === "23505") return json(409, { error: "重複了（同名或同一組通行碼已經存在）" });
      if (code === "23514") return json(400, { error: "格式不對（名稱 1–40 字）" });
      return json(500, { error: "伺服器錯誤：" + safeMessage(e) });
    }
  };
}
