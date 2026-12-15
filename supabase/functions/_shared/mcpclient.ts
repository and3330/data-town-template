// 呼叫外部 MCP（Streamable HTTP）：initialize → tools/list 或 tools/call。
// 只連 https 公開網址、不跟轉址；回應裡如果出現金鑰就遮掉。
import { assertPublicHost, HttpError, isObj, safeHttpsUrl } from "./util.ts";

export interface McpTarget { url: string; headerName?: string; headerValue?: string; secrets?: string[] }

function parseBody(text: string, contentType: string): Record<string, unknown> | null {
  if (contentType.includes("text/event-stream")) {
    let last: Record<string, unknown> | null = null;
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try { const v = JSON.parse(line.slice(5).trim()); if (isObj(v) && ("result" in v || "error" in v)) last = v; } catch { /* 略過 */ }
    }
    return last;
  }
  try { const v = JSON.parse(text); return isObj(v) ? v : null; } catch { return null; }
}

export function createMcpClient(t: McpTarget, fetchFn: typeof fetch = fetch, timeoutMs = 20_000) {
  const parsed = safeHttpsUrl(t.url);
  const url = parsed.toString();
  let session = "";
  let nextId = 1;
  const hide = [t.headerValue, ...(t.secrets ?? [])].filter((x): x is string => typeof x === "string" && x.length >= 8);
  const mask = (s: string) => hide.reduce((acc, x) => acc.split(x).join("[已遮蔽]"), s);

  async function post(payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18",
    };
    if (t.headerName && t.headerValue) headers[t.headerName] = t.headerValue;
    if (session) headers["Mcp-Session-Id"] = session;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    await assertPublicHost(parsed);
    let res: Response;
    try {
      res = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(payload), redirect: "manual", signal: ctrl.signal });
    } catch { throw new HttpError(502, "連不到外部 MCP（或超過 20 秒）"); }
    finally { clearTimeout(timer); }
    if (res.status >= 300 && res.status < 400) throw new HttpError(502, "外部 MCP 要求轉址，為了安全不跟");
    if (res.status === 401 || res.status === 403) throw new HttpError(502, `外部 MCP 拒絕（HTTP ${res.status}），請檢查金鑰`);
    const sid = res.headers.get("mcp-session-id");
    if (sid) session = sid;
    const text = mask(await res.text());
    if (!res.ok && res.status !== 202) throw new HttpError(502, `外部 MCP HTTP ${res.status}`);
    if (!("id" in payload)) return null;
    const body = parseBody(text, res.headers.get("content-type") ?? "");
    if (!body) throw new HttpError(502, "外部 MCP 回應看不懂");
    if (isObj(body.error)) throw new HttpError(502, `外部 MCP 錯誤：${String(body.error.message ?? "").slice(0, 200)}`);
    return isObj(body.result) ? body.result : {};
  }

  async function init() {
    await post({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "data-town-knowledge-mcp", version: "1.0.0" } } });
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  return {
    async listTools(): Promise<{ name: string; description?: string; inputSchema?: unknown }[]> {
      await init();
      const r = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: {} });
      const tools = r && Array.isArray(r.tools) ? r.tools as Record<string, unknown>[] : [];
      return tools.filter((x) => typeof x.name === "string").slice(0, 200)
        .map((x) => ({ name: String(x.name), description: typeof x.description === "string" ? x.description.slice(0, 1000) : undefined, inputSchema: x.inputSchema }));
    },
    async callTool(name: string, args: unknown): Promise<Record<string, unknown>> {
      await init();
      return await post({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args ?? {} } }) ?? {};
    },
  };
}
