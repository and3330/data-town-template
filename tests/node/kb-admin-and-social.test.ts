// 中央知識庫大樓後台（申請、核准、通行碼、外部整合）和社群發文流程（核准、退回、撤回、改期、回覆）。
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { kbAdminHandler } from "../../supabase/functions/_shared/kbadmin.ts";
import { socialSendHandler, socialSyncHandler } from "../../supabase/functions/_shared/handlers.ts";
import { checkDraft, draftIdempotencyKey } from "../../supabase/functions/_shared/social.ts";
import type { Zernio } from "../../supabase/functions/_shared/zernio.ts";
import { dropDb, fakeWorld, freshDb, hasPg, sha256 } from "./helpers.ts";

const OWNER = "00000000-0000-0000-0000-00000000000a";
const STAFF = "00000000-0000-0000-0000-00000000000b";
const post = (h: (r: Request) => Promise<Response>, body: unknown, headers: Record<string, string> = {}) =>
  h(new Request("https://demo.supabase.co/functions/v1/x", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }))
    .then(async (r) => ({ status: r.status, body: await r.json() }));

describe("貼文檢查（不用資料庫）", () => {
  const now = new Date("2026-12-14T02:00:00Z");
  const ok = { id: 1, platform: "instagram", zernio_account_id: "acc", content: "哈囉", image_url: "https://demo.b-cdn.net/a.jpg",
    scheduled_at: new Date(now.getTime() + 60 * 60_000).toISOString(), revision: 1, retry_count: 0 };
  it("合格的貼文沒有錯誤", () => assert.deepEqual(checkDraft(ok as never, now, new Set(["acc"])), []));
  it("太早、待補、沒圖、超字數、帳號沒綁都會擋", () => {
    const errs = checkDraft({ ...ok, scheduled_at: new Date(now.getTime() + 5 * 60_000).toISOString(), content: "待補" + "字".repeat(2200), image_url: null, zernio_account_id: "zzz" } as never, now, new Set(["acc"]));
    assert.ok(errs.length >= 5, errs.join("；"));
  });
  it("同一版本同一次重試用同一個 Idempotency-Key", () => {
    assert.equal(draftIdempotencyKey({ id: 7, revision: 2, retry_count: 1 }), "draft-7-r2-t1");
  });
});

describe("後台與發文（本機資料庫）", { skip: !hasPg() && "沒有本機 Postgres" }, () => {
  const DB = "town_node_admin";
  // deno-lint-ignore no-explicit-any
  let sql: any;
  const sent: { key: string; content: string }[] = [];
  let zernioFails = false;
  const zernio: Zernio = {
    dryRun: false,
    listAccounts: async () => [{ id: "acc_ig", platform: "instagram", name: "demo.shop" }],
    createPost: async (p, key) => { if (zernioFails) throw new Error("Zernio 500"); sent.push({ key, content: p.content }); return { id: `post_${sent.length}`, status: "scheduled" }; },
    getPost: async () => ({ status: "published" }),
    deletePost: async () => {},
    reply: async () => ({ id: "r1" }),
    inbox: async () => [{ kind: "comment", platform: "instagram", accountId: "acc_ig", ref: "cmt_1", from: "小明", text: "有分期嗎？" }],
    metrics: async () => [{ platform: "instagram", account: "demo.shop", followers: 1234 }],
  };

  before(async () => {
    sql = await freshDb(DB);
    await sql`insert into auth.users (id, email) values (${OWNER}, 'owner@example.com'), (${STAFF}, 'staff@example.com')`;
    await sql`insert into public.dashboard_allowlist (user_id, email, role) values (${OWNER}, 'owner@example.com', 'owner'), (${STAFF}, 'staff@example.com', 'staff')`;
    await sql`insert into knowledge.panel_admins (user_id) values (${OWNER})`;
  });
  after(async () => { await sql?.end(); dropDb(DB); });

  it("AI 申請通行碼只送指紋；後台要兩步驟驗證和管理員身分", async () => {
    const anon = kbAdminHandler({ sql, supabaseUrl: "https://demo.supabase.co", anonKey: "anon" });
    const bad = await post(anon, { action: "request", name: "grok-bot", sha256: "not-a-hash", purpose: "查資料" });
    assert.equal(bad.status, 400);
    const token = "grok-token-cccccccccccccccccccc";
    const req = await post(anon, { action: "request", name: "grok-bot", sha256: await sha256(token), purpose: "查知識庫、寫回報" });
    assert.equal(req.status, 200);
    assert.equal((await post(anon, { action: "overview" })).status, 401, "沒登入不能看後台");

    const aal1 = kbAdminHandler({ sql, supabaseUrl: "", anonKey: "", userOverride: { id: OWNER, email: "owner@example.com", aal: "aal1" } });
    assert.equal((await post(aal1, { action: "overview" })).status, 403, "沒完成兩步驟不能進");
    const staff = kbAdminHandler({ sql, supabaseUrl: "", anonKey: "", userOverride: { id: STAFF, email: null, aal: "aal2" } });
    assert.equal((await post(staff, { action: "overview" })).status, 403, "不在管理員名單不能進");
    await sql`insert into knowledge.panel_admins (user_id) values (${STAFF})`;
    assert.equal((await post(staff, { action: "overview" })).status, 403, "在管理員名單、但不是老闆也不能進");
    await sql`delete from knowledge.panel_admins where user_id = ${STAFF}`;

    const admin = kbAdminHandler({ sql, supabaseUrl: "", anonKey: "", userOverride: { id: OWNER, email: "owner@example.com", aal: "aal2" } });
    const ov = await post(admin, { action: "overview" });
    assert.equal(ov.status, 200);
    assert.ok(!JSON.stringify(ov.body).includes(await sha256(token)), "後台不能回傳完整指紋");
    const reqId = ov.body.requests[0].id;
    assert.equal((await post(admin, { action: "decide_request", id: reqId, approve: true, scopes: ["read", "write"] })).status, 200);
    assert.equal((await post(admin, { action: "decide_request", id: reqId, approve: true })).status, 409, "不能核准兩次");
    const [t] = await sql`select agent_name, scopes from knowledge.agent_tokens where token_sha256 = ${await sha256(token)}`;
    assert.deepEqual({ ...t, scopes: [...t.scopes] }, { agent_name: "grok-bot", scopes: ["read", "write"] });
    const tid = (await post(admin, { action: "overview" })).body.tokens[0].id;
    assert.equal((await post(admin, { action: "update_token", id: tid, enabled: false })).status, 200);
    const [d] = await sql`select enabled, disabled_at from knowledge.agent_tokens where id = ${tid}`;
    assert.equal(d.enabled, false);
    assert.ok(d.disabled_at);
    const [a] = await sql`select count(*)::int as n from knowledge.admin_audit`;
    assert.ok(a.n >= 2, "每個管理動作都要留紀錄");
  });

  it("外部整合：金鑰存進 Vault、測試抓工具清單、後台不回傳金鑰", async () => {
    const world = fakeWorld();
    const admin = kbAdminHandler({ sql, supabaseUrl: "", anonKey: "", fetchFn: world.fetchFn, userOverride: { id: OWNER, email: "o@example.com", aal: "aal2" } });
    const r = await post(admin, { action: "save_connector", slug: "weather", name: "天氣", url: "https://mcp.example.com/mcp", auth_type: "key", header_name: "X-Api-Key", header_prefix: "", key: "ext-secret-key-123456" });
    assert.deepEqual(r.body, { ok: true, tools: ["weather", "send_alert"] });
    const ov = await post(admin, { action: "overview" });
    assert.ok(!JSON.stringify(ov.body).includes("ext-secret-key-123456"));
    assert.equal(ov.body.connectors[0].has_key, true);
    assert.equal(ov.body.connectors[0].allow_write_tools, false, "會改東西的工具預設關閉");
    const local = await post(admin, { action: "save_connector", slug: "evil", url: "https://localhost/mcp" });
    assert.equal(local.status, 400, "不能連 localhost");
  });

  it("外部整合「登入授權」：自動登記 → 登入頁 → 導回換權杖存進 Vault → 讀工具；權杖過期自動換新", async () => {
    const world = fakeWorld();
    const admin = kbAdminHandler({ sql, supabaseUrl: "https://demo.supabase.co", anonKey: "", fetchFn: world.fetchFn, userOverride: { id: OWNER, email: "o@example.com", aal: "aal2" } });
    const saved = await post(admin, { action: "save_connector", slug: "notes", name: "筆記", url: "https://notes.example.com/mcp", auth_type: "oauth", catalog_key: "notes" });
    assert.deepEqual(saved.body, { ok: true, needs_login: true }, "還沒授權就不測試，請老闆登入");

    const start = await post(admin, { action: "oauth_start", slug: "notes" });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const auth = new URL(start.body.authorize_url);
    assert.equal(auth.origin + auth.pathname, "https://oauth.example.com/authorize");
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    assert.equal(auth.searchParams.get("redirect_uri"), "https://demo.supabase.co/functions/v1/kb-admin");
    assert.deepEqual(world.oauth.registered, ["https://demo.supabase.co/functions/v1/kb-admin"]);
    const state = auth.searchParams.get("state")!;

    const anon = kbAdminHandler({ sql, supabaseUrl: "https://demo.supabase.co", anonKey: "", fetchFn: world.fetchFn });
    const bad = await anon(new Request(`https://demo.supabase.co/functions/v1/kb-admin?state=${"x".repeat(40)}&code=good-code`));
    assert.equal(bad.status, 400, "不認得的 state 要擋");
    const cb = await anon(new Request(`https://demo.supabase.co/functions/v1/kb-admin?state=${state}&code=good-code`));
    const page = await cb.text();
    assert.equal(cb.status, 200, page);
    assert.match(page, /已完成連接，讀到 1 個工具/);
    assert.ok(!page.includes("at-1") && !page.includes("rt-1"), "權杖不能出現在頁面上");
    const again = await anon(new Request(`https://demo.supabase.co/functions/v1/kb-admin?state=${state}&code=good-code`));
    assert.equal(again.status, 400, "同一個 state 不能用兩次");

    const ov = await post(admin, { action: "overview" });
    const c = ov.body.connectors.find((x: { slug: string }) => x.slug === "notes");
    assert.equal(c.has_key, true);
    assert.equal(c.tool_count, 1);
    assert.equal(c.catalog_key, "notes");
    assert.ok(!JSON.stringify(ov.body).includes("at-1") && !JSON.stringify(ov.body).includes("rt-1"), "後台不能回傳權杖");

    // 權杖過期：測試連線時自動用 refresh_token 換新，存回 Vault
    const [k] = await sql`select knowledge.connector_get_key('notes') as k`;
    const tok = JSON.parse(k.k);
    await sql`select knowledge.connector_set_key('notes', ${JSON.stringify({ ...tok, expires_at: Date.now() - 1000 })})`;
    const t = await post(admin, { action: "test_connector", slug: "notes" });
    assert.equal(t.body.ok, true, JSON.stringify(t.body));
    assert.equal(world.oauth.refreshed, 1);
    const [k2] = await sql`select knowledge.connector_get_key('notes') as k`;
    assert.equal(JSON.parse(k2.k).access_token, "at-2");

    // 換了網址：舊權杖清掉，要重新授權
    await post(admin, { action: "save_connector", slug: "notes", name: "筆記", url: "https://notes.example.com/mcp2", auth_type: "oauth" });
    const [k3] = await sql`select knowledge.connector_get_key('notes') as k`;
    assert.equal(k3.k, "");
  });

  it("只有老闆能核准；核准會送 Zernio 並帶 Idempotency-Key；連按兩次第二次 409", async () => {
    await sql`insert into public.social_accounts (platform, account_name, zernio_account_id) values ('instagram', 'demo.shop', 'acc_ig')`;
    const [d] = await sql`insert into public.drafts (platform, zernio_account_id, content, image_url, scheduled_at)
                          values ('instagram', 'acc_ig', '新課程開跑', 'https://demo.b-cdn.net/post-images/2026-12-14-a.jpg', now() + interval '2 hours') returning id`;
    const staff = socialSendHandler({ sql, zernio, supabaseUrl: "", anonKey: "", userOverride: { id: STAFF, email: null, aal: "aal1" } });
    assert.equal((await post(staff, { action: "approve_draft", id: d.id })).status, 403);
    const ownerAal1 = socialSendHandler({ sql, zernio, supabaseUrl: "", anonKey: "", userOverride: { id: OWNER, email: null, aal: "aal1" } });
    assert.equal((await post(ownerAal1, { action: "approve_draft", id: d.id })).status, 403, "老闆沒完成兩步驟驗證也不能核准");
    const owner = socialSendHandler({ sql, zernio, supabaseUrl: "", anonKey: "", userOverride: { id: OWNER, email: null, aal: "aal2" } });
    const [r1, r2] = await Promise.all([post(owner, { action: "approve_draft", id: d.id }), post(owner, { action: "approve_draft", id: d.id })]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].key, `draft-${d.id}-r1-t0`);
  });

  it("檢查沒過就擋下並退回原狀態；Zernio 失敗標成 failed 可以重試", async () => {
    const owner = socialSendHandler({ sql, zernio, supabaseUrl: "", anonKey: "", userOverride: { id: OWNER, email: null, aal: "aal2" } });
    const [d] = await sql`insert into public.drafts (platform, zernio_account_id, content, scheduled_at) values ('instagram', 'acc_ig', '待補', now() + interval '1 hour') returning id`;
    const r = await post(owner, { action: "approve_draft", id: d.id });
    assert.equal(r.status, 422);
    assert.equal((await sql`select status from public.drafts where id = ${d.id}`)[0].status, "draft");
    const [e] = await sql`insert into public.drafts (platform, zernio_account_id, content, scheduled_at) values ('threads', 'acc_ig', '短文', now() + interval '1 hour') returning id`;
    zernioFails = true;
    assert.equal((await post(owner, { action: "approve_draft", id: e.id })).status, 502);
    zernioFails = false;
    const [f] = await sql`select status, retry_count from public.drafts where id = ${e.id}`;
    assert.deepEqual({ ...f }, { status: "failed", retry_count: 1 });
    assert.equal((await post(owner, { action: "approve_draft", id: e.id })).status, 200);
    assert.equal(sent.at(-1)!.key, `draft-${e.id}-r1-t1`, "重試要換新的 Idempotency-Key");
  });

  it("排程同步：要排程密碼；更新發布狀態、數據、把新留言放進待審", async () => {
    const sync = socialSyncHandler({ sql, zernio });
    const no = await sync(new Request("https://x.supabase.co/functions/v1/social-sync", { method: "POST" }));
    assert.equal(no.status, 401);
    await sql`insert into knowledge.settings (key, value) values ('cron_secret_sha256', ${sql.json(await sha256("cron-pass"))})
              on conflict (key) do update set value = excluded.value`;
    await sql`update public.drafts set scheduled_at = now() - interval '1 minute' where status = 'scheduled'`;
    const res = await sync(new Request("https://x.supabase.co/functions/v1/social-sync", { method: "POST", headers: { "x-cron-secret": "cron-pass" } }));
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.ok(body.posts.published >= 1);
    assert.equal(body.metrics, 1);
    assert.equal(body.inbox.added, 1);
    const [r] = await sql`select status, ai_reply from public.reply_approvals where original_ref = 'cmt_1'`;
    assert.deepEqual({ ...r }, { status: "pending", ai_reply: null }, "新留言只放進待審，不會自動回");
  });
});
