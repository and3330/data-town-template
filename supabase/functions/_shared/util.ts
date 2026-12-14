// 共用小工具：這個檔案不用 Deno 專屬的東西，Node 測試也能直接 import。
export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, mcp-session-id, mcp-protocol-version",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
};

export function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS, ...extra },
  });
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function bearer(req: Request): string {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer (\S+)$/.exec(h);
  return m ? m[1] : "";
}

// 錯誤訊息：去掉換行和可能夾帶的金鑰樣子的長字串，最多 300 字
export function safeMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return Array.from(raw.replace(/[\r\n]+/g, " ").replace(/[A-Za-z0-9_\-]{32,}/g, "[已遮蔽]")).slice(0, 300).join("");
}

export class HttpError extends Error {
  status: number;
  detail?: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

// 外部網址檢查：只收一般的 https 網域，擋 localhost、內網、IP 位址
export function safeHttpsUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpError(400, "網址格式不對"); }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) throw new HttpError(400, "只接受一般的 https 網址");
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|lan|home|corp)$/.test(host) ||
      /^[\d.]+$/.test(host) || host.startsWith("[") || host.includes(":")) {
    throw new HttpError(400, "這個網址的主機不允許（不能是 localhost、內網或 IP 位址）");
  }
  return u;
}

// 台北時間（台灣沒有日光節約，固定 +8）
export function taipeiLocal(d: Date): string {
  return new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 19);
}

export function env(name: string, fallback = ""): string {
  // deno-lint-ignore no-explicit-any
  const g = globalThis as any;
  const v = g.Deno?.env?.get?.(name) ?? g.process?.env?.[name];
  return typeof v === "string" ? v : fallback;
}
