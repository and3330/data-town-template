// 外部整合的「登入授權」（OAuth）：照 MCP 的授權規範走
//   1. 找授權伺服器（先問 MCP 網址，再看 .well-known）
//   2. 自動登記一個用戶端（Dynamic Client Registration）
//   3. 帶 PKCE 的授權碼流程：老闆在對方網站登入、同意
//   4. 對方導回 kb-admin，拿授權碼換權杖；權杖存進 Vault，不回傳給瀏覽器
// 快過期時用 refresh_token 換新的。所有對外連線都只連 https 公開網址、不跟轉址。
// 這個檔案不用 Deno 專屬的東西，Node 測試也能直接 import。
import { assertPublicHost, HttpError, isObj, type Obj, safeHttpsUrl } from "./util.ts";

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function challengeOf(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

async function safeUrl(raw: unknown): Promise<URL> {
  const u = safeHttpsUrl(String(raw));
  await assertPublicHost(u);
  return u;
}

async function getJson(fetchFn: typeof fetch, url: string): Promise<Obj | null> {
  try {
    const res = await fetchFn((await safeUrl(url)).toString(), { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { Accept: "application/json" } });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const body = await res.json().catch(() => null);
    return isObj(body) ? body : null;
  } catch { return null; }
}

export interface Discovery { authorization_endpoint: string; token_endpoint: string; registration_endpoint?: string; scope?: string; resource: string }

export async function discover(fetchFn: typeof fetch, mcpUrl: string): Promise<Discovery> {
  const u = await safeUrl(mcpUrl);
  const path = u.pathname.replace(/\/$/, "");
  // 沒帶權杖去敲一下 MCP，對方通常會回 401 並在 WWW-Authenticate 告訴我們設定放在哪
  let hinted: string | null = null;
  try {
    const probe = await fetchFn(u.toString(), {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "knowledge-mcp-gateway", version: "1" } } }),
    });
    hinted = /resource_metadata="([^"]+)"/.exec(probe.headers.get("www-authenticate") || "")?.[1] ?? null;
    await probe.body?.cancel();
  } catch { /* 敲不到就用預設位置 */ }
  let resourceMeta: Obj | null = null;
  for (const candidate of [hinted, `${u.origin}/.well-known/oauth-protected-resource${path}`, `${u.origin}/.well-known/oauth-protected-resource`]) {
    if (candidate && (resourceMeta = await getJson(fetchFn, candidate))) break;
  }
  const servers = resourceMeta && Array.isArray(resourceMeta.authorization_servers) ? resourceMeta.authorization_servers : [];
  const issuer = await safeUrl(typeof servers[0] === "string" ? servers[0] : u.origin);
  const ipath = issuer.pathname.replace(/\/$/, "");
  let meta: Obj | null = null;
  for (const candidate of [`${issuer.origin}/.well-known/oauth-authorization-server${ipath}`, `${issuer.origin}/.well-known/oauth-authorization-server`,
    `${issuer.origin}/.well-known/openid-configuration${ipath}`, `${issuer.origin}${ipath}/.well-known/openid-configuration`]) {
    if ((meta = await getJson(fetchFn, candidate))) break;
  }
  if (!meta || typeof meta.authorization_endpoint !== "string" || typeof meta.token_endpoint !== "string") {
    throw new HttpError(502, "找不到這個服務的登入授權設定，它可能不支援登入授權（改用「貼金鑰」試試）");
  }
  if (Array.isArray(meta.code_challenge_methods_supported) && !meta.code_challenge_methods_supported.includes("S256")) {
    throw new HttpError(502, "這個服務的登入方式不夠安全（不支援 PKCE），不接");
  }
  await safeUrl(meta.authorization_endpoint);
  await safeUrl(meta.token_endpoint);
  const scopes = resourceMeta && Array.isArray(resourceMeta.scopes_supported)
    ? resourceMeta.scopes_supported.filter((s): s is string => typeof s === "string" && /^[\x21\x23-\x5B\x5D-\x7E]{1,100}$/.test(s)).slice(0, 30) : [];
  return {
    authorization_endpoint: meta.authorization_endpoint, token_endpoint: meta.token_endpoint,
    registration_endpoint: typeof meta.registration_endpoint === "string" ? meta.registration_endpoint : undefined,
    scope: scopes.length ? scopes.join(" ") : undefined,
    resource: resourceMeta && typeof resourceMeta.resource === "string" ? resourceMeta.resource : u.toString(),
  };
}

export async function registerClient(fetchFn: typeof fetch, d: Discovery, redirectUri: string): Promise<{ client_id: string; client_secret?: string }> {
  if (!d.registration_endpoint) throw new HttpError(502, "這個服務不開放自動登記，目前接不上（改用「貼金鑰」試試）");
  let res: Response;
  try {
    res = await fetchFn((await safeUrl(d.registration_endpoint)).toString(), {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_name: "Data Town Knowledge Gateway", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"], token_endpoint_auth_method: "none" }),
    });
  } catch { throw new HttpError(502, "登記時連不上對方"); }
  const body = await res.json().catch(() => null);
  if (!res.ok || !isObj(body) || typeof body.client_id !== "string") throw new HttpError(502, `對方不接受登記（HTTP ${res.status}）`);
  return { client_id: body.client_id, client_secret: typeof body.client_secret === "string" ? body.client_secret : undefined };
}

export function authorizeUrl(d: Discovery, clientId: string, redirectUri: string, state: string, challenge: string): string {
  const url = safeHttpsUrl(d.authorization_endpoint);
  const q: Record<string, string> = { response_type: "code", client_id: clientId, redirect_uri: redirectUri, state, code_challenge: challenge,
    code_challenge_method: "S256", resource: d.resource, ...(d.scope ? { scope: d.scope } : {}) };
  for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
  return url.toString();
}

export interface OAuthTokens { access_token: string; refresh_token?: string; expires_at: number | null; client_secret?: string }

async function tokenRequest(fetchFn: typeof fetch, endpoint: string, form: URLSearchParams, what: string): Promise<Obj> {
  let res: Response;
  try {
    res = await fetchFn((await safeUrl(endpoint)).toString(), {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: form.toString(),
    });
  } catch { throw new HttpError(502, `${what}時連不上對方`); }
  const body = await res.json().catch(() => null);
  if (!res.ok || !isObj(body) || typeof body.access_token !== "string") throw new HttpError(502, `${what}失敗（HTTP ${res.status}）`);
  return body;
}

export async function exchangeCode(fetchFn: typeof fetch, oauth: Obj, pending: Obj, code: string): Promise<OAuthTokens> {
  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: String(pending.redirect_uri),
    client_id: String(oauth.client_id), code_verifier: String(pending.verifier), resource: String(oauth.resource ?? "") });
  if (typeof pending.client_secret === "string") form.set("client_secret", pending.client_secret);
  const body = await tokenRequest(fetchFn, String(oauth.token_endpoint), form, "換取授權");
  return {
    access_token: String(body.access_token),
    refresh_token: typeof body.refresh_token === "string" ? body.refresh_token : undefined,
    expires_at: typeof body.expires_in === "number" ? Date.now() + body.expires_in * 1000 : null,
    client_secret: typeof pending.client_secret === "string" ? pending.client_secret : undefined,
  };
}

// 權杖快過期（剩 1 分鐘內）就換新；回傳新的權杖（沒換就回 null）
export async function refreshIfNeeded(fetchFn: typeof fetch, oauth: Obj, tok: OAuthTokens, now = Date.now()): Promise<OAuthTokens | null> {
  if (typeof tok.expires_at !== "number" || tok.expires_at - 60_000 > now) return null;
  if (typeof tok.refresh_token !== "string" || typeof oauth.token_endpoint !== "string") {
    throw new HttpError(502, "授權已過期，請老闆在管理後台按「重新授權」");
  }
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: String(oauth.client_id ?? "") });
  if (typeof tok.client_secret === "string") form.set("client_secret", tok.client_secret);
  let body: Obj;
  try { body = await tokenRequest(fetchFn, oauth.token_endpoint, form, "換新授權"); }
  catch { throw new HttpError(502, "授權已失效，請老闆在管理後台按「重新授權」"); }
  return {
    ...tok, access_token: String(body.access_token),
    refresh_token: typeof body.refresh_token === "string" ? body.refresh_token : tok.refresh_token,
    expires_at: typeof body.expires_in === "number" ? now + body.expires_in * 1000 : null,
  };
}

// 依整合設定組出要送給對方的認證標頭。OAuth 權杖換新後會存回 Vault。
// deno-lint-ignore no-explicit-any
export async function connectorAuth(sql: any, conn: Obj, fetchFn: typeof fetch): Promise<{ headerName?: string; headerValue?: string; secrets: string[] }> {
  if (conn.auth_type === "public") return { secrets: [] };
  const [k] = await sql`select knowledge.connector_get_key(${String(conn.slug)}) as k`;
  const stored = typeof k?.k === "string" ? k.k : "";
  if (conn.auth_type === "key") {
    if (!stored) throw new HttpError(503, "這個整合要金鑰，但還沒存");
    return { headerName: String(conn.header_name ?? "Authorization"), headerValue: `${conn.header_prefix ?? ""}${stored}`, secrets: [stored] };
  }
  let tok: OAuthTokens;
  try { tok = JSON.parse(stored); } catch { throw new HttpError(503, "這個整合還沒完成登入授權，請老闆在管理後台按「登入授權」"); }
  if (!isObj(tok) || typeof tok.access_token !== "string") throw new HttpError(503, "這個整合還沒完成登入授權，請老闆在管理後台按「登入授權」");
  const fresh = await refreshIfNeeded(fetchFn, isObj(conn.oauth) ? conn.oauth : {}, tok);
  if (fresh) {
    tok = fresh;
    try { await sql`select knowledge.connector_set_key(${String(conn.slug)}, ${JSON.stringify(tok)})`; } catch { /* 存不回去就下次再換 */ }
  }
  const secrets = [tok.access_token, tok.refresh_token, tok.client_secret].filter((s): s is string => typeof s === "string" && s.length >= 8);
  return { headerName: "Authorization", headerValue: `Bearer ${tok.access_token}`, secrets };
}
