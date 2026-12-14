// 中央知識庫大樓（kb-admin）的請求處理。
//   request：AI 申請通行碼，不用登入（只收名稱、用途、通行碼的 sha256 指紋）。
//   其他動作：要登入、完成兩步驟驗證（aal2）、在 knowledge.panel_admins 名單裡，而且是小鎮名單裡的老闆（owner）。
// 這裡從頭到尾都不會收到或回傳通行碼原文；外部 MCP 的金鑰只寫進 Vault，不會回傳。
import { verifyUser, type AuthedUser } from "./auth.ts";
import { createMcpClient } from "./mcpclient.ts";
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

  async function testConnector(slug: string) {
    const [c] = await sql`select slug, url, auth_type, header_name, header_prefix from knowledge.gateway_connectors where slug = ${slug}`;
    if (!c) throw new HttpError(404, "沒有這個整合");
    let headerValue: string | undefined;
    if (c.auth_type === "key") {
      const [k] = await sql`select knowledge.connector_get_key(${slug}) as k`;
      if (!k?.k) throw new HttpError(400, "這個整合要金鑰，但還沒存");
      headerValue = `${c.header_prefix ?? ""}${k.k}`;
    }
    try {
      const tools = await createMcpClient({ url: c.url, headerName: c.header_name, headerValue }, deps.fetchFn).listTools();
      await sql`update knowledge.gateway_connectors set tools = ${sql.json(tools)}, tools_checked_at = now(), last_error = null, updated_at = now() where slug = ${slug}`;
      return { ok: true, tools: tools.map((t) => t.name) };
    } catch (e) {
      const msg = e instanceof HttpError ? e.message : safeMessage(e);
      await sql`update knowledge.gateway_connectors set last_error = ${msg}, tools_checked_at = now(), updated_at = now() where slug = ${slug}`;
      return { ok: false, error: msg };
    }
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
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
            sql`select slug, name, url, auth_type, header_name, header_prefix, enabled, allow_write_tools, (secret_id is not null) as has_key,
                       jsonb_array_length(tools) as tool_count, tools, tools_checked_at, last_error
                  from knowledge.gateway_connectors order by slug`,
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
          const authType = body.auth_type === "key" ? "key" : "public";
          const headerName = String(body.header_name ?? "Authorization");
          const headerPrefix = body.header_prefix === undefined ? "Bearer " : String(body.header_prefix);
          const allowWrite = body.allow_write_tools === true; // 會改東西的工具（發文、寄信、刪除…）預設關閉
          await sql`insert into knowledge.gateway_connectors (slug, name, url, auth_type, header_name, header_prefix, enabled, allow_write_tools)
                    values (${slug}, ${String(body.name ?? slug)}, ${url}, ${authType}, ${headerName}, ${headerPrefix}, ${body.enabled !== false}, ${allowWrite})
                    on conflict (slug) do update set name = excluded.name, url = excluded.url, auth_type = excluded.auth_type,
                      header_name = excluded.header_name, header_prefix = excluded.header_prefix, enabled = excluded.enabled,
                      allow_write_tools = excluded.allow_write_tools, updated_at = now()`;
          if (typeof body.key === "string" && body.key.trim()) {
            await sql`select knowledge.connector_set_key(${slug}, ${body.key.trim()})`;
          }
          await audit(actor, "connector.save", slug, { url, auth_type: authType, allow_write_tools: allowWrite, key_changed: typeof body.key === "string" && !!body.key.trim() });
          return json(200, await testConnector(slug));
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
