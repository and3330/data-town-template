// 測試共用：本機 Postgres（套好 migration 的全新資料庫）＋假的外部服務。
// 需要本機 Postgres 16＋pgvector，並設好 PGHOST／PGPORT／PGUSER（和 tests/sql/run.sh 一樣）。
// 沒有資料庫時，用到資料庫的測試會自動略過。
import { execFileSync } from "node:child_process";
import postgres from "postgres";
import { createBunny } from "../../supabase/functions/_shared/bunny.ts";
import { createDrive } from "../../supabase/functions/_shared/gdrive.ts";

export function hasPg(): boolean {
  try { execFileSync("pg_isready", { stdio: "ignore" }); return true; } catch { return false; }
}

// deno-lint-ignore no-explicit-any
export async function freshDb(name: string): Promise<any> {
  const db = execFileSync("bash", ["tests/sql/setup-db.sh"], { env: { ...process.env, DB: name }, encoding: "utf8" }).trim().split("\n").pop()!;
  const host = process.env.PGHOST ?? "localhost";
  return postgres({
    host, port: Number(process.env.PGPORT ?? 5432), user: process.env.PGUSER ?? "postgres", database: db,
    prepare: false, max: 2, onnotice: () => {},
  });
}

export function dropDb(name: string) {
  try { execFileSync("dropdb", ["--if-exists", name], { stdio: "ignore" }); } catch { /* 略過 */ }
}

export const sha256 = async (s: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");

// 假的 OpenAI、Google Drive、Bunny、外部 MCP。calls 記下每一次呼叫，方便檢查。
export function fakeWorld() {
  const calls: { method: string; url: string; body?: string }[] = [];
  const driveFiles = new Map<string, { name: string; parent?: string; text?: string; folder?: boolean; trashed?: boolean }>();
  const bunnyFiles = new Map<string, Uint8Array>();
  let n = 0;
  // 假的「登入授權」服務：oauth.example.com 是授權伺服器，notes.example.com 是要登入才能用的 MCP
  const oauth = { registered: [] as string[], issued: 0, refreshed: 0, lastAuthorize: null as URLSearchParams | null, expiresIn: 3600 };
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : undefined;
    calls.push({ method, url, body });
    const u = new URL(url);

    if (u.host === "api.openai.com") {
      const inputs = JSON.parse(body ?? "{}").input as string[];
      return reply(200, { data: inputs.map((_, i) => ({ index: i, embedding: Array(1536).fill(0.01 * (i + 1)) })) });
    }
    if (u.host === "oauth2.googleapis.com") return reply(200, { access_token: "fake-access", expires_in: 3600 });
    if (u.host === "www.googleapis.com") {
      if (method === "GET" && u.pathname === "/drive/v3/files") return reply(200, { files: [] });
      if (method === "GET") return reply(200, { id: u.pathname.split("/").pop(), trashed: false });
      if (method === "POST" && u.pathname === "/drive/v3/files") {
        const meta = JSON.parse(body ?? "{}");
        const id = `folder${++n}`;
        driveFiles.set(id, { name: meta.name, parent: meta.parents?.[0], folder: true });
        return reply(200, { id });
      }
      if (method === "POST" && u.pathname === "/upload/drive/v3/files") {
        const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n/s.exec(body ?? "")?.[1] ?? "{}");
        const text = /text\/markdown; charset=UTF-8\r\n\r\n([\s\S]*)\r\n--/.exec(body ?? "")?.[1];
        const id = `file${++n}`;
        driveFiles.set(id, { name: meta.name, parent: meta.parents?.[0], text });
        return reply(200, { id });
      }
      if (method === "PATCH") {
        const id = decodeURIComponent(u.pathname.split("/").pop()!);
        const f = driveFiles.get(id);
        if (f && u.pathname.startsWith("/upload/")) f.text = body;
        else if (f && body && JSON.parse(body).trashed === true) f.trashed = true;
        return reply(200, { id });
      }
    }
    if (u.host.endsWith("storage.bunnycdn.com")) {
      const path = decodeURIComponent(u.pathname);
      if (method === "GET") {
        const prefix = path;
        const list = [...bunnyFiles.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ ObjectName: k.slice(prefix.length), Length: bunnyFiles.get(k)!.byteLength, IsDirectory: false }));
        return reply(200, list);
      }
      if (method === "PUT") {
        bunnyFiles.set(path, init.body as Uint8Array);
        return reply(201, { HttpCode: 201 });
      }
    }
    if (u.host === "notes.example.com") {
      if (u.pathname === "/.well-known/oauth-protected-resource/mcp") {
        return reply(200, { resource: "https://notes.example.com/mcp", authorization_servers: ["https://oauth.example.com"], scopes_supported: ["notes.read"] });
      }
      if (u.pathname !== "/mcp") return reply(404, {});
      const auth = (init.headers as Record<string, string> | undefined)?.["Authorization"] ?? "";
      if (!/^Bearer at-\d+$/.test(auth)) {
        return new Response(null, { status: 401, headers: { "www-authenticate": 'Bearer resource_metadata="https://notes.example.com/.well-known/oauth-protected-resource/mcp"' } });
      }
      const msg = JSON.parse(body ?? "{}");
      if (!("id" in msg)) return new Response(null, { status: 202 });
      if (msg.method === "initialize") return reply(200, { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18" } });
      if (msg.method === "tools/list") return reply(200, { jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "search_notes", description: "搜尋筆記", inputSchema: { type: "object" } }] } });
      if (msg.method === "tools/call") return reply(200, { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `用 ${auth.slice(7)} 查到筆記` }] } });
    }
    if (u.host === "oauth.example.com") {
      if (u.pathname === "/.well-known/oauth-authorization-server") {
        return reply(200, { issuer: "https://oauth.example.com", authorization_endpoint: "https://oauth.example.com/authorize", token_endpoint: "https://oauth.example.com/token",
          registration_endpoint: "https://oauth.example.com/register", code_challenge_methods_supported: ["S256"] });
      }
      if (u.pathname === "/register" && method === "POST") {
        const r = JSON.parse(body ?? "{}");
        oauth.registered.push(r.redirect_uris?.[0]);
        return reply(201, { client_id: "client-1" });
      }
      if (u.pathname === "/token" && method === "POST") {
        const f = new URLSearchParams(body ?? "");
        if (f.get("grant_type") === "authorization_code") {
          if (f.get("code") !== "good-code" || !f.get("code_verifier") || f.get("client_id") !== "client-1") return reply(400, { error: "invalid_grant" });
          oauth.issued++;
          return reply(200, { access_token: `at-${oauth.issued}`, refresh_token: "rt-1", expires_in: oauth.expiresIn, token_type: "Bearer" });
        }
        if (f.get("grant_type") === "refresh_token" && f.get("refresh_token") === "rt-1") {
          oauth.refreshed++; oauth.issued++;
          return reply(200, { access_token: `at-${oauth.issued}`, expires_in: 3600, token_type: "Bearer" });
        }
        return reply(400, { error: "unsupported" });
      }
      return reply(404, {});
    }
    if (u.host === "mcp.example.com") {
      const msg = JSON.parse(body ?? "{}");
      if (init.headers && (init.headers as Record<string, string>)["X-Api-Key"] !== "ext-secret-key-123456") return reply(401, {});
      if (!("id" in msg)) return new Response(null, { status: 202 });
      if (msg.method === "initialize") return reply(200, { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18" } }, { "mcp-session-id": "s1" });
      if (msg.method === "tools/list") return reply(200, { jsonrpc: "2.0", id: msg.id, result: { tools: [
        { name: "weather", description: "查天氣", inputSchema: { type: "object" } },
        { name: "send_alert", description: "發警報給所有人", inputSchema: { type: "object" } }] } });
      if (msg.method === "tools/call") {
        return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `晴天：${msg.params.arguments.city}` }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } });
      }
    }
    return reply(404, { error: "fake: no route " + url });
  }) as typeof fetch;

  const drive = createDrive({ clientId: "cid", clientSecret: "csecret", refreshToken: "rtoken" }, fetchFn);
  const bunny = createBunny({ storageKey: "bunny-key", zone: "demo-zone", cdnBase: "https://demo.b-cdn.net" }, fetchFn);
  return { fetchFn, calls, driveFiles, bunnyFiles, drive, bunny, oauth };
}
