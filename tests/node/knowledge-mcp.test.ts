// 中央知識庫 MCP：通行碼、權限、寫卡→向量→雲端硬碟、知識圖譜、回報、Bunny 上傳、外部 MCP 閘道。
// 最後一組：只裝知識庫（沒有 Google 金鑰、沒有 Bunny）也能用，雲端硬碟交給 AI 的連接器備份，老闆的 Claude Code 登記 Grok Bot 通行碼。
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createKnowledgeMcp, gatewayToolKind } from "../../supabase/functions/knowledge-mcp/mcp.ts";
import { isPrivateIp } from "../../supabase/functions/_shared/util.ts";
import { dropDb, fakeWorld, freshDb, hasPg, sha256 } from "./helpers.ts";

const DB = "town_node_mcp";
const URL_ = "https://demo.supabase.co/functions/v1/knowledge-mcp";

describe("外部整合工具分類、內網 IP（不用資料庫）", () => {
  it("查詢類算 read，發文、寄信、刪除、分不出來的算 write", () => {
    for (const n of ["accounts_list", "posts_get", "show_inbox", "search_tools", "read_wiki_structure", "ask_wiki_question", "getAnalytics"]) {
      assert.equal(gatewayToolKind({ name: n }), "read", n);
    }
    for (const n of ["posts_create", "posts_publish_now", "messages_send_inbox_message", "ui_send_message", "call_tool", "posts_delete",
                     "publishNow", "do_magic", "get_and_delete"]) {
      assert.equal(gatewayToolKind({ name: n }), "write", n);
    }
    assert.equal(gatewayToolKind({ name: "weather", annotations: { readOnlyHint: true } }), "read");
    assert.equal(gatewayToolKind({ name: "list_x", annotations: { destructiveHint: true } }), "write");
  });
  it("內網、本機、雲端中繼資料 IP 都擋", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      assert.equal(isPrivateIp(ip), true, ip);
    }
    for (const ip of ["8.8.8.8", "104.18.1.1", "2606:4700::1111"]) assert.equal(isPrivateIp(ip), false, ip);
  });
});

describe("knowledge-mcp", { skip: !hasPg() && "沒有本機 Postgres" }, () => {
  // deno-lint-ignore no-explicit-any
  let sql: any;
  let world: ReturnType<typeof fakeWorld>;
  let handle: (r: Request) => Promise<Response>;
  const WRITE = "write-token-aaaaaaaaaaaaaaaaaaaa";
  const READ = "read-token-bbbbbbbbbbbbbbbbbbbbbb";
  const VIEWER = "viewer-token-dddddddddddddddddddd";
  const ADMIN = "admin-token-eeeeeeeeeeeeeeeeeeeee";
  let id = 1;

  const rpc = async (token: string | null, method: string, params: unknown = {}, ua = "claude-code/2.0") => {
    const res = await handle(new Request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": ua, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
    }));
    return { status: res.status, body: res.status === 202 ? null : await res.json() };
  };
  const call = async (token: string, name: string, args: unknown = {}, ua?: string) => {
    const r = await rpc(token, "tools/call", { name, arguments: args }, ua);
    const res = r.body.result;
    return { isError: res.isError === true, text: res.content[0].text as string, data: res.isError ? null : JSON.parse(res.content[0].text) };
  };

  before(async () => {
    sql = await freshDb(DB);
    world = fakeWorld();
    handle = createKnowledgeMcp({ sql, archive: { openaiKey: "sk-test", drive: world.drive, fetchFn: world.fetchFn }, bunny: world.bunny, fetchFn: world.fetchFn });
    await sql`insert into knowledge.agent_tokens (agent_name, token_sha256, role, scopes, denied_tools, connectors)
              values ('claude-code', ${await sha256(WRITE)}, 'agent', '{read,write}', '{}', '{weather}'),
                     ('reader', ${await sha256(READ)}, 'agent', '{read}', '{semantic_search}', '{}'),
                     ('town-viewer', ${await sha256(VIEWER)}, 'viewer', '{read}', '{}', '{weather}'),
                     ('owner-cc', ${await sha256(ADMIN)}, 'owner', '{read,write,admin}', '{}', '{}')`;
  });
  after(async () => { await sql?.end(); dropDb(DB); });

  it("沒有通行碼就 401，錯的通行碼也是", async () => {
    assert.equal((await rpc(null, "tools/list")).status, 401);
    assert.equal((await rpc("wrong-token-xxxxxxxxxxxxxxxxx", "tools/list")).status, 401);
  });

  it("initialize 回伺服器資訊和三步規則；通知回 202", async () => {
    const r = await rpc(WRITE, "initialize", { protocolVersion: "2025-06-18" });
    assert.equal(r.body.result.serverInfo.name, "knowledge-mcp");
    assert.match(r.body.result.instructions, /開工前先查/);
    assert.match(r.body.result.instructions, /回報/);
    const n = await handle(new Request(URL_, { method: "POST", headers: { authorization: `Bearer ${WRITE}` }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }));
    assert.equal(n.status, 202);
  });

  it("tools/list 只列這組通行碼能用的工具", async () => {
    const names = (t: string) => rpc(t, "tools/list").then((r) => r.body.result.tools.map((x: { name: string }) => x.name));
    const w = await names(WRITE), r = await names(READ);
    assert.ok(w.includes("register_resource") && w.includes("link_resources") && w.includes("get_graph"));
    assert.ok(!w.includes("archive_now"), "沒有 admin 不能看到 archive_now");
    assert.ok(r.includes("search_resources") && !r.includes("register_resource"));
    assert.ok(!r.includes("semantic_search"), "被禁用的工具不能出現");
    const denied = await call(READ, "register_resource", { slug: "sop:x", title: "x" });
    assert.ok(denied.isError && /write/.test(denied.text));
  });

  it("viewer（小鎮看板）只能用 town_stats，就算 scopes 有 read、也勾了整合", async () => {
    const names = (await rpc(VIEWER, "tools/list")).body.result.tools.map((x: { name: string }) => x.name);
    assert.deepEqual(names, ["town_stats"]);
    const ex = await call(VIEWER, "export_cards", {});
    assert.ok(ex.isError, "viewer 不能匯出");
    const ok = await call(VIEWER, "town_stats");
    assert.equal(ok.isError, false, ok.text);
  });

  it("一次最多 20 個批次請求", async () => {
    const batch = Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: 1000 + i, method: "ping" }));
    const res = await handle(new Request(URL_, { method: "POST", headers: { authorization: `Bearer ${WRITE}` }, body: JSON.stringify(batch) }));
    assert.equal(res.status, 400);
  });

  it("X-KB-Client 標頭會記成客戶端", async () => {
    const res = await handle(new Request(URL_, { method: "POST", headers: { authorization: `Bearer ${WRITE}`, "x-kb-client": "cc" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/call", params: { name: "log_task", arguments: { task: "測試客戶端", result: "ok" } } }) }));
    const id = JSON.parse((await res.json()).result.content[0].text).id;
    const [t] = await sql`select client from knowledge.task_log where id = ${id}`;
    assert.equal(t.client, "cc");
  });

  it("寫卡：算向量、備份成 markdown 到「中央知識庫/部門」，並記一筆寫入", async () => {
    await call(WRITE, "register_resource", { slug: "project:customer-care", kind: "project", title: "客服專案", department: "service" });
    const r = await call(WRITE, "register_resource", {
      slug: "sop:refund-flow", title: "退費流程", department: "service", summary: "七天內可退", content: "先確認訂單編號，再走退款。",
      relations: [{ type: "part_of", to: "project:customer-care" }, { type: "relates_to", to: "project:customer-care" }],
    });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.created, true);
    assert.match(r.data.向量, /已算/);
    assert.match(r.data.雲端硬碟, /已備份/);
    assert.deepEqual(r.data.關聯, ["part_of → project:customer-care"]);
    assert.match(r.data.關聯沒建成[0], /只能用/);
    const [c] = await sql`select count(*)::int as n from knowledge.rag_chunks where source_key = 'sop:refund-flow' and embedding is not null`;
    assert.ok(c.n >= 1);
    const files = [...world.driveFiles.values()];
    const root = files.find((f) => f.folder && f.name === "中央知識庫");
    const dept = files.find((f) => f.folder && f.name === "客服（service）");
    const md = files.find((f) => f.name === "sop__refund-flow.md");
    assert.ok(root && dept && md, "要建出 中央知識庫/客服（service）/sop__refund-flow.md");
    assert.match(md!.text ?? "", /## 關聯\n\n- 屬於：\[\[project:customer-care\]\] 客服專案/);
    const [w] = await sql`select agent_client from knowledge.agent_writes where action = 'register_resource.create' and slug = 'sop:refund-flow'`;
    assert.equal(w.agent_client, "Claude Code");
  });

  it("沒有關聯的新卡會被提醒；link_resources 補上後圖譜查得到", async () => {
    const r = await call(WRITE, "register_resource", { slug: "person:amy", kind: "person", title: "Amy（客服主管）", department: "service" });
    assert.match(r.data.提醒, /link_resources/);
    const l = await call(WRITE, "link_resources", { from: "project:customer-care", to: "person:amy", type: "made_by" });
    assert.equal(l.data.created, true);
    const bad = await call(WRITE, "link_resources", { from: "project:customer-care", to: "person:nobody", type: "made_by" });
    assert.ok(bad.isError && /找不到 person:nobody/.test(bad.text));
    const g = await call(READ, "get_graph", { slug: "sop:refund-flow", depth: 2 });
    assert.equal(g.data.nodes.length, 3);
    assert.equal(g.data.edges.length, 2);
    const types = await call(READ, "list_relation_types");
    assert.ok(types.data.relation_types.some((t: { code: string }) => t.code === "part_of"));
    const h = await call(READ, "graph_health");
    assert.equal(h.data.relations, 2);
  });

  it("log_task 回報：記交辦人、狀態、沒做完的", async () => {
    const r = await call(WRITE, "log_task", { task: "整理退費 SOP", assigned_by: "老闆", status: "partial", result: "中文版完成", not_done: "英文版還沒寫", entry_slugs: ["sop:refund-flow"] }, "grok-bot/1.0");
    assert.equal(r.isError, false, r.text);
    const [t] = await sql`select client, assigned_by, status, not_done from knowledge.task_log where id = ${r.data.id}`;
    assert.deepEqual({ ...t }, { client: "Grok Bot", assigned_by: "老闆", status: "partial", not_done: "英文版還沒寫" });
  });

  it("語意搜尋用向量＋關鍵字；搜尋不到限閱卡", async () => {
    await sql`insert into knowledge.entries (slug, kind, title, content, sensitivity) values ('note:salary', 'note', '薪資表', '退費 薪資 機密', 'restricted')`;
    const r = await call(WRITE, "semantic_search", { query: "退費" });
    assert.equal(r.data.mode, "hybrid");
    assert.ok(r.data.items.some((i: { slug: string }) => i.slug === "sop:refund-flow"));
    assert.ok(!JSON.stringify(r.data).includes("note:salary"));
    const k = await call(READ, "search_resources", { query: "薪資" });
    assert.equal(k.data.items.length, 0);
    const g = await call(READ, "get_resource", { slug: "note:salary" });
    assert.ok(g.isError);
  });

  it("限閱卡：write 不能改；admin 更新時沒帶 sensitivity 不會被降成一般卡", async () => {
    const w = await call(WRITE, "register_resource", { slug: "note:salary", title: "薪資表（改）", content: "公開了" });
    assert.ok(w.isError && /限閱/.test(w.text), "write 權限不能蓋掉限閱卡");
    const a = await call(ADMIN, "register_resource", { slug: "note:salary", title: "薪資表 2027", content: "放在人事資料夾" });
    assert.equal(a.isError, false, a.text);
    const [e] = await sql`select sensitivity, title from knowledge.entries where slug = 'note:salary'`;
    assert.deepEqual({ ...e }, { sensitivity: "restricted", title: "薪資表 2027" });
  });

  it("卡片改成限閱或刪掉，雲端硬碟舊備份會丟進垃圾桶", async () => {
    const r = await call(WRITE, "register_resource", { slug: "note:will-hide", title: "之後要藏起來", content: "暫時公開" });
    assert.equal(r.isError, false, r.text);
    const [s] = await sql`select a.drive_file_id from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id where e.slug = 'note:will-hide'`;
    assert.ok(s.drive_file_id, "先有備份");
    const h = await call(ADMIN, "register_resource", { slug: "note:will-hide", title: "之後要藏起來", content: "機密", sensitivity: "restricted" });
    assert.equal(h.isError, false, h.text);
    assert.equal(world.driveFiles.get(s.drive_file_id)?.trashed, true, "限閱後舊備份要進垃圾桶");

    const r2 = await call(WRITE, "register_resource", { slug: "note:will-delete", title: "之後要刪", content: "x" });
    assert.equal(r2.isError, false, r2.text);
    const [s2] = await sql`select a.drive_file_id from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id where e.slug = 'note:will-delete'`;
    await sql`delete from knowledge.entries where slug = 'note:will-delete'`;
    await call(ADMIN, "archive_now", {});
    assert.equal(world.driveFiles.get(s2.drive_file_id)?.trashed, true, "刪卡後舊備份要進垃圾桶");
    const [n] = await sql`select count(*)::int as n from knowledge.drive_trash`;
    assert.equal(n.n, 0);
  });

  it("upload_file：存到 Bunny、建 file 卡、同名不覆蓋", async () => {
    const b64 = Buffer.from("hello pdf").toString("base64");
    const r = await call(WRITE, "upload_file", { folder: "uploads", filename: "2026-12-14-refund-flow.pdf", title: "退費流程 PDF", department: "service", content_base64: b64 });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.url, "https://demo.b-cdn.net/uploads/2026-12-14-refund-flow.pdf");
    assert.ok(world.bunnyFiles.has("/demo-zone/uploads/2026-12-14-refund-flow.pdf"));
    const [f] = await sql`select entry_slug, size_bytes from knowledge.files where filename = '2026-12-14-refund-flow.pdf'`;
    assert.equal(f.entry_slug, "file:2026-12-14-refund-flow.pdf");
    const again = await call(WRITE, "upload_file", { folder: "uploads", filename: "2026-12-14-refund-flow.pdf", title: "x", content_base64: b64 });
    assert.ok(again.isError && /同名/.test(again.text));
    const badName = await call(WRITE, "upload_file", { folder: "uploads", filename: "refund.pdf", title: "x", content_base64: b64 });
    assert.ok(badName.isError);
  });

  it("大檔案用 PUT /files/<folder>/<檔名> 上傳", async () => {
    const res = await handle(new Request(`${URL_}/files/uploads/2026-12-14-big.mp4?title=${encodeURIComponent("大影片")}&department=service`, {
      method: "PUT", headers: { authorization: `Bearer ${WRITE}` }, body: new Uint8Array(2048),
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.slug, "file:2026-12-14-big.mp4");
    const ro = await handle(new Request(`${URL_}/files/uploads/2026-12-14-big2.mp4`, { method: "PUT", headers: { authorization: `Bearer ${READ}` }, body: "x" }));
    assert.equal(ro.status, 403);
  });

  it("草稿和回覆只能新增，不能核准", async () => {
    const d = await call(WRITE, "add_draft", { platform: "instagram", content: "新課程開跑" });
    assert.equal(d.data.status, "draft");
    const tools = (await rpc(WRITE, "tools/list")).body.result.tools.map((x: { name: string }) => x.name);
    assert.ok(!tools.some((n: string) => /approve|send|publish|decide/.test(n)));
  });

  it("外部 MCP 閘道：金鑰從 Vault 讀、工具名是 代號__工具、每次呼叫都記錄", async () => {
    await sql`insert into knowledge.gateway_connectors (slug, name, url, auth_type, header_name, header_prefix, tools)
              values ('weather', '天氣', 'https://mcp.example.com/mcp', 'key', 'X-Api-Key', '', ${sql.json([
                { name: "weather", description: "查天氣", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
                { name: "send_alert", description: "發警報", inputSchema: { type: "object" } }])})`;
    await sql`select knowledge.connector_set_key('weather', 'ext-secret-key-123456')`;
    const list = (await rpc(WRITE, "tools/list")).body.result.tools.map((x: { name: string }) => x.name);
    assert.ok(list.includes("weather__weather"));
    const ro = (await rpc(READ, "tools/list")).body.result.tools.map((x: { name: string }) => x.name);
    assert.ok(!ro.includes("weather__weather"), "沒開放這個整合的通行碼看不到");
    assert.ok(!list.includes("weather__send_alert"), "會改東西的工具預設看不到");
    const blocked = await rpc(WRITE, "tools/call", { name: "weather__send_alert", arguments: {} });
    assert.equal(blocked.body.result.isError, true, "也不能直接呼叫");
    await sql`update knowledge.gateway_connectors set allow_write_tools = true where slug = 'weather'`;
    const list2 = (await rpc(WRITE, "tools/list")).body.result.tools.map((x: { name: string }) => x.name);
    assert.ok(list2.includes("weather__send_alert"), "老闆打開之後，有 write 的通行碼才看得到");
    await sql`update knowledge.gateway_connectors set allow_write_tools = false where slug = 'weather'`;
    const r = await rpc(WRITE, "tools/call", { name: "weather__weather", arguments: { city: "台北" } });
    assert.equal(r.body.result.content[0].text, "晴天：台北");
    const [c] = await sql`select agent_name, slug, tool, ok from knowledge.gateway_calls order by id desc limit 1`;
    assert.deepEqual({ ...c }, { agent_name: "claude-code", slug: "weather", tool: "weather", ok: true });
  });

  it("外部整合「登入授權」型：用 Vault 裡的權杖呼叫，回應裡的權杖會被遮掉", async () => {
    await sql`insert into knowledge.gateway_connectors (slug, name, url, auth_type, oauth, tools)
              values ('notes', '筆記', 'https://notes.example.com/mcp', 'oauth',
                      ${sql.json({ token_endpoint: "https://oauth.example.com/token", client_id: "client-1", resource: "https://notes.example.com/mcp" })},
                      ${sql.json([{ name: "search_notes", description: "搜尋筆記", inputSchema: { type: "object" } }])})`;
    await sql`update knowledge.agent_tokens set connectors = array_append(connectors, 'notes') where agent_name = 'claude-code'`;
    const before = await rpc(WRITE, "tools/call", { name: "notes__search_notes", arguments: {} });
    assert.equal(before.body.result.isError, true, "還沒授權要說清楚");
    assert.match(before.body.result.content[0].text, /登入授權/);
    await sql`select knowledge.connector_set_key('notes', ${JSON.stringify({ access_token: "at-77777777", refresh_token: "rt-1", expires_at: Date.now() + 3600_000 })})`;
    const r = await rpc(WRITE, "tools/call", { name: "notes__search_notes", arguments: {} });
    assert.equal(r.body.result.isError, undefined, JSON.stringify(r.body));
    assert.equal(r.body.result.content[0].text, "用 [已遮蔽] 查到筆記");
  });

  it("export_cards 分頁匯出，含關聯，不含限閱卡", async () => {
    const p1 = await call(READ, "export_cards", { limit: 2 });
    assert.equal(p1.data.cards.length, 2);
    assert.equal(p1.data.done, false);
    const p2 = await call(READ, "export_cards", { after: p1.data.next_after, limit: 500 });
    assert.equal(p2.data.done, true);
    const all = [...p1.data.cards, ...p2.data.cards];
    assert.ok(!all.some((c: { slug: string }) => c.slug === "note:salary"));
    const sop = all.find((c: { slug: string }) => c.slug === "sop:refund-flow");
    assert.deepEqual(sop.relations, [{ type: "part_of", to: "project:customer-care" }]);
  });
});

describe("只裝知識庫：沒有 Google 金鑰、沒有 Bunny", { skip: !hasPg() && "沒有本機 Postgres" }, () => {
  const DB2 = "town_node_mcp_lite";
  // deno-lint-ignore no-explicit-any
  let sql: any;
  let world: ReturnType<typeof fakeWorld>;
  let handle: (r: Request) => Promise<Response>;
  const OWNER = "owner-token-ffffffffffffffffffffff";
  const GROK = "grok-token-gggggggggggggggggggggg";
  const ADMIN_AGENT = "admin-agent-token-hhhhhhhhhhhhhhh";
  let id = 5000;
  const post = async (token: string, method: string, params: unknown, headers: Record<string, string> = {}) => {
    const res = await handle(new Request(URL_, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }) }));
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const call = async (token: string, name: string, args: unknown = {}, headers: Record<string, string> = {}) => {
    const res = (await post(token, "tools/call", { name, arguments: args }, headers)).body.result;
    return { isError: res.isError === true, text: res.content[0].text as string, data: res.isError ? null : JSON.parse(res.content[0].text) };
  };
  const state = async (slug: string) =>
    (await sql`select a.needs_drive, a.drive_file_id from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id where e.slug = ${slug}`)[0];

  before(async () => {
    sql = await freshDb(DB2);
    world = fakeWorld();
    handle = createKnowledgeMcp({ sql, archive: { openaiKey: "sk-test", drive: null, fetchFn: world.fetchFn }, bunny: null, fetchFn: world.fetchFn });
    await sql`insert into knowledge.agent_tokens (agent_name, token_sha256, role, scopes)
              values ('cc-office', ${await sha256(OWNER)}, 'owner', '{read,write,admin}'),
                     ('helper', ${await sha256(ADMIN_AGENT)}, 'agent', '{read,write,admin}')`;
  });
  after(async () => { await sql?.end(); dropDb(DB2); });

  it("寫卡照常算向量；雲端硬碟不是錯誤，而是請 AI 用連接器備份", async () => {
    const r = await call(OWNER, "register_resource", { slug: "note:lite-hello", title: "第一張卡", content: "只裝了知識庫" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.data.向量, /已算/);
    assert.match(r.data.雲端硬碟, /還沒備份（1 張）/);
    assert.match(r.data.雲端硬碟, /drive_backup_pending/);
    assert.ok(!world.calls.some((c) => c.url.includes("googleapis.com")), "沒有金鑰就不該連 Google");
  });

  it("drive_backup_pending 給內容和位置；drive_backup_done 回報後就不再列出", async () => {
    const p = await call(OWNER, "drive_backup_pending");
    assert.equal(p.data.root_folder, "中央知識庫");
    assert.equal(p.data.cards.length, 1);
    const card = p.data.cards[0];
    assert.deepEqual([card.slug, card.folder, card.filename, card.drive_file_id], ["note:lite-hello", "總務（general）", "note__lite-hello.md", null]);
    assert.match(card.markdown, /^# 第一張卡/);

    const bad = await call(OWNER, "drive_backup_done", { saved: [{ slug: card.slug, drive_file_id: "https://drive.google.com/file/d/abc", version: card.version }] });
    assert.ok(bad.isError && /檔案 ID/.test(bad.text), "網址不能當檔案 ID");
    const stale = await call(OWNER, "drive_backup_done", { saved: [{ slug: card.slug, drive_file_id: "1AbCdEfGhIjKlMnOp", version: "2000-01-01|2000-01-01" }] });
    assert.deepEqual(stale.data.期間又被改過要重存, ["note:lite-hello"]);
    assert.equal((await state("note:lite-hello")).needs_drive, true);

    const ok = await call(OWNER, "drive_backup_done", { saved: [{ slug: card.slug, drive_file_id: "1AbCdEfGhIjKlMnOp", version: card.version }] });
    assert.deepEqual(ok.data.已備份, ["note:lite-hello"]);
    assert.equal(ok.data.remaining, 0);
    assert.deepEqual({ ...(await state("note:lite-hello")) }, { needs_drive: false, drive_file_id: "1AbCdEfGhIjKlMnOp" });
    assert.equal((await call(OWNER, "drive_backup_pending")).data.cards.length, 0);
  });

  it("卡片改了會再列出來，並帶著原本的檔案 ID（更新同一個檔）；改成限閱就請 AI 丟垃圾桶", async () => {
    await call(OWNER, "register_resource", { slug: "note:lite-hello", title: "第一張卡", content: "改過了" });
    const p = await call(OWNER, "drive_backup_pending");
    assert.equal(p.data.cards[0].drive_file_id, "1AbCdEfGhIjKlMnOp");
    assert.match(p.data.cards[0].markdown, /改過了/);

    await call(OWNER, "register_resource", { slug: "note:lite-hello", title: "第一張卡", content: "機密", sensitivity: "restricted" });
    const q = await call(OWNER, "drive_backup_pending");
    assert.equal(q.data.cards.length, 0, "限閱卡不備份");
    assert.deepEqual(q.data.to_trash, ["1AbCdEfGhIjKlMnOp"]);
    const d = await call(OWNER, "drive_backup_done", { trashed: ["1AbCdEfGhIjKlMnOp"] });
    assert.equal(d.data.垃圾桶已清, 1);
    assert.equal((await call(OWNER, "drive_backup_pending")).data.to_trash.length, 0);
  });

  it("沒有 Bunny：upload_file 直接說還沒設定，其他工具不受影響", async () => {
    const up = await call(OWNER, "upload_file", { folder: "uploads", filename: "2026-12-20-a.txt", content_base64: "aGk=" });
    assert.ok(up.isError && /Bunny 還沒設定/.test(up.text));
    assert.equal((await call(OWNER, "search_resources", { query: "第一張" })).isError, false);
  });

  it("register_token：老闆的 Claude Code 登記 Grok Bot 的指紋，只能給 read／write", async () => {
    const fp = await sha256(GROK);
    const names = (await post(ADMIN_AGENT, "tools/list", {})).body.result.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes("register_token"));
    const notOwner = await call(ADMIN_AGENT, "register_token", { name: "grok-bot-office", fingerprint: fp });
    assert.ok(notOwner.isError && /owner/.test(notOwner.text), "不是老闆本人的通行碼不能登記");
    const admin = await call(OWNER, "register_token", { name: "grok-bot-office", fingerprint: fp, scopes: ["read", "admin"] });
    assert.ok(admin.isError && /admin/.test(admin.text), "不能發 admin");
    const raw = await call(OWNER, "register_token", { name: "grok-bot-office", fingerprint: GROK });
    assert.ok(raw.isError && /指紋/.test(raw.text), "不收通行碼本身");

    const ok = await call(OWNER, "register_token", { name: "grok-bot-office", fingerprint: fp });
    assert.equal(ok.isError, false, ok.text);
    assert.deepEqual(ok.data.scopes, ["read", "write"]);
    const [t] = await sql`select role, scopes from knowledge.agent_tokens where token_sha256 = ${fp}`;
    assert.deepEqual({ ...t }, { role: "agent", scopes: ["read", "write"] });
    const [a] = await sql`select actor, action, target from knowledge.admin_audit order by id desc limit 1`;
    assert.deepEqual({ ...a }, { actor: "mcp:cc-office", action: "token.issue", target: "grok-bot-office" });
    const dup = await call(OWNER, "register_token", { name: "grok-bot-2", fingerprint: fp });
    assert.ok(dup.isError && /已經登記/.test(dup.text));

    const grokTools = (await post(GROK, "tools/list", {})).body.result.tools.map((x: { name: string }) => x.name);
    assert.ok(grokTools.includes("register_resource") && grokTools.includes("drive_backup_pending"));
    assert.ok(!grokTools.includes("register_token") && !grokTools.includes("archive_now"));
  });

  it("介面版 Grok Bot 帶不了 X-KB-Client：通行碼名稱 grok 開頭就記成 grok", async () => {
    const r = await call(GROK, "log_task", { task: "Grok Bot 接上知識庫", result: "ok" }, { "user-agent": "python-httpx/0.27" });
    assert.equal(r.isError, false, r.text);
    const [t] = await sql`select agent, client from knowledge.task_log where id = ${r.data.id}`;
    assert.deepEqual({ ...t }, { agent: "grok-bot-office", client: "grok" });
  });
});
