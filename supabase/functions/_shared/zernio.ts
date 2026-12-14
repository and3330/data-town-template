// Zernio：真的發文、回覆、抓數據。金鑰只在伺服器端（Supabase Secrets 的 ZERNIO_API_KEY）。
//
// ⚠️ 學員第一次部署前，Claude Code 要先讀 Zernio 官方文件（https://docs.zernio.com/llms.txt）
//    對照下面 PATHS 和每個函式的參數。標了 VERIFY 的地方是 2026-12 文件還在 v1→v2 調整中、
//    範本作者沒辦法實測的部分。預設是試跑模式（不會真的發文）；對完、改好、試跑測過，才把 ZERNIO_DRY_RUN 設成 0。
//
// 已從官方文件確認（2026-12）：
//   - Base URL：https://zernio.com/api/v1，Header：Authorization: Bearer <key>
//   - 建立排程：POST /posts，body { content, platforms:[{platform, accountId}], scheduledFor, timezone, mediaItems:[{url}] }
//     scheduledFor 沒帶時區就照 timezone 解讀；過去的時間會「立刻發布」。
//   - Idempotency-Key header：24 小時內同一把 key 重送只會回原本那篇。
//   - 帳號清單：GET /accounts
import { HttpError, isObj, safeMessage, taipeiLocal } from "./util.ts";

export const PATHS = {
  accounts: "/accounts",
  posts: "/posts",
  post: (id: string) => `/posts/${encodeURIComponent(id)}`,                       // GET 查狀態、DELETE 刪除排程（VERIFY：刪除）
  replyComment: (commentId: string) => `/comments/${encodeURIComponent(commentId)}/replies`, // VERIFY
  replyDm: (conversationId: string) => `/conversations/${encodeURIComponent(conversationId)}/messages`, // VERIFY
  inboxComments: "/inbox/comments",                                                // VERIFY
  inboxDms: "/inbox/conversations",                                                // VERIFY
  analytics: "/analytics",                                                         // VERIFY
};

export interface ZernioPostInput {
  platform: string; accountId: string; content: string; imageUrl?: string | null; scheduledAt: Date;
}
export interface ZernioReplyInput { kind: "comment" | "dm"; platform: string; accountId: string | null; ref: string; text: string }
export interface Zernio {
  dryRun: boolean;
  listAccounts(): Promise<{ id: string; platform: string; name: string }[]>;
  createPost(p: ZernioPostInput, idempotencyKey: string): Promise<{ id: string; status: string }>;
  getPost(id: string): Promise<{ status: string; error?: string }>;
  deletePost(id: string): Promise<void>;
  reply(r: ZernioReplyInput, idempotencyKey: string): Promise<{ id: string }>;
  inbox(): Promise<{ kind: "comment" | "dm"; platform: string; accountId: string; ref: string; from: string; text: string }[]>;
  metrics(day: string): Promise<{ platform: string; account: string; followers?: number; reach?: number; engagement?: number; posts?: number }[]>;
}

const PLATFORM_SLUG: Record<string, string> = {
  facebook: "facebook", instagram: "instagram", threads: "threads", x: "twitter", linkedin: "linkedin", tiktok: "tiktok", youtube: "youtube",
};
const FROM_SLUG: Record<string, string> = Object.fromEntries(Object.entries(PLATFORM_SLUG).map(([k, v]) => [v, k]));
export const toOurPlatform = (p: string) => FROM_SLUG[p] ?? p;

export function createZernio(opts: { apiKey: string; dryRun: boolean; base?: string; fetchFn?: typeof fetch }): Zernio {
  const base = (opts.base || "https://zernio.com/api/v1").replace(/\/$/, "");
  const f = opts.fetchFn ?? fetch;

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
    if (!opts.apiKey) throw new HttpError(503, "ZERNIO_API_KEY 還沒設定（自己到 Supabase Secrets 貼上）");
    let res: Response;
    try {
      res = await f(base + path, {
        method, redirect: "manual",
        headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new HttpError(502, "連不到 Zernio"); }
    const out = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) throw new HttpError(502, "Zernio 金鑰錯誤或過期：到 Zernio 重建一把，自己重貼到 Supabase Secrets");
    if (!res.ok) {
      const msg = isObj(out) ? String(out.error ?? out.message ?? out.code ?? "") : "";
      throw new HttpError(502, `Zernio HTTP ${res.status}${msg ? `：${safeMessage(msg)}` : ""}`);
    }
    return isObj(out) ? out : { data: out };
  }

  const fakeId = () => `dryrun-${crypto.randomUUID()}`;

  return {
    dryRun: opts.dryRun,
    async listAccounts() {
      const r = await call("GET", PATHS.accounts);
      const list = (Array.isArray(r.accounts) ? r.accounts : Array.isArray(r.data) ? r.data : []) as Record<string, unknown>[];
      return list.map((a) => ({
        id: String(a._id ?? a.id ?? ""),
        platform: toOurPlatform(String(a.platform ?? "")),
        name: String(a.username ?? a.displayName ?? a.name ?? ""),
      })).filter((a) => a.id);
    },
    async createPost(p, key) {
      if (opts.dryRun) return { id: fakeId(), status: "scheduled" };
      const body = {
        content: p.content,
        platforms: [{ platform: PLATFORM_SLUG[p.platform] ?? p.platform, accountId: p.accountId }],
        scheduledFor: taipeiLocal(p.scheduledAt),
        timezone: "Asia/Taipei",
        ...(p.imageUrl ? { mediaItems: [{ url: p.imageUrl }] } : {}),
      };
      const r = await call("POST", PATHS.posts, body, { "Idempotency-Key": key });
      const post = isObj(r.post) ? r.post : r;
      const id = String(post._id ?? post.id ?? "");
      if (!id) throw new HttpError(502, "Zernio 沒有回傳貼文 id");
      return { id, status: String(post.status ?? "scheduled") };
    },
    async getPost(id) {
      if (opts.dryRun || id.startsWith("dryrun-")) return { status: "scheduled" };
      const r = await call("GET", PATHS.post(id));
      const post = isObj(r.post) ? r.post : r;
      const platforms = Array.isArray(post.platforms) ? post.platforms as Record<string, unknown>[] : [];
      const failed = platforms.find((x) => x.status === "failed");
      return { status: String(post.status ?? ""), error: failed ? safeMessage(failed.errorMessage ?? failed.error ?? "發布失敗") : undefined };
    },
    async deletePost(id) {
      if (opts.dryRun || id.startsWith("dryrun-")) return;
      await call("DELETE", PATHS.post(id));
    },
    async reply(r, key) {
      if (opts.dryRun) return { id: fakeId() };
      const path = r.kind === "comment" ? PATHS.replyComment(r.ref) : PATHS.replyDm(r.ref);
      const out = await call("POST", path, { text: r.text, message: r.text, accountId: r.accountId }, { "Idempotency-Key": key }); // VERIFY 欄位名稱
      const obj = isObj(out.reply) ? out.reply : isObj(out.message) ? out.message : out;
      return { id: String(obj.id ?? obj._id ?? "sent") };
    },
    async inbox() {
      if (opts.dryRun) return [];
      const items: Awaited<ReturnType<Zernio["inbox"]>> = [];
      for (const [kind, path] of [["comment", PATHS.inboxComments], ["dm", PATHS.inboxDms]] as const) {
        const r = await call("GET", path);
        const list = (Array.isArray(r.data) ? r.data : Array.isArray(r.comments) ? r.comments : Array.isArray(r.conversations) ? r.conversations : []) as Record<string, unknown>[];
        for (const c of list) {
          const ref = String(c.id ?? c._id ?? c.commentId ?? c.conversationId ?? "");
          const text = String(c.text ?? c.message ?? c.lastMessage ?? "");
          if (!ref || !text) continue;
          items.push({ kind, platform: toOurPlatform(String(c.platform ?? "")), accountId: String(c.accountId ?? ""), ref,
            from: String((isObj(c.author) ? c.author.name : c.from) ?? ""), text });
        }
      }
      return items;
    },
    async metrics(day) {
      if (opts.dryRun) return [];
      const r = await call("GET", `${PATHS.analytics}?${new URLSearchParams({ date: day })}`);
      const list = (Array.isArray(r.data) ? r.data : Array.isArray(r.accounts) ? r.accounts : []) as Record<string, unknown>[];
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      return list.map((a) => ({
        platform: toOurPlatform(String(a.platform ?? "")), account: String(a.username ?? a.accountId ?? a.account ?? ""),
        followers: num(a.followers), reach: num(a.reach ?? a.impressions ?? a.views), engagement: num(a.engagement), posts: num(a.posts),
      })).filter((m) => m.platform && m.account);
    },
  };
}
