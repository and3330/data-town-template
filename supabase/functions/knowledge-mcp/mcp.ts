// 中央知識庫 MCP（Streamable HTTP，JSON 回應）
// Claude Code、Grok Bot 這類 AI 用「Authorization: Bearer <通行碼>」連進來；資料庫只存通行碼的 sha256 指紋。
// 工具權限：read 查詢、write 寫入（不能核准或發送）、admin 管理。tools/list 只列出這組通行碼能用的工具。
import { cardMarkdown, cardRelations, DRIVE_ROOT_NAME, driveFileName, driveFolderName, runArchive, type ArchiveDeps, type ArchiveResult } from "../_shared/archive.ts";
import type { Bunny } from "../_shared/bunny.ts";
import { embedTexts, toVectorLiteral } from "../_shared/embed.ts";
import { createMcpClient } from "../_shared/mcpclient.ts";
import { connectorAuth } from "../_shared/oauth.ts";
import { bearer, CORS_HEADERS, HttpError, isObj, json, type Obj, safeMessage, sha256Hex } from "../_shared/util.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;
type Scope = "read" | "write" | "admin";
interface Agent { id: number; agent_name: string; role: string; scopes: string[]; denied_tools: string[]; connectors: string[] }
interface Ctx { sql: Sql; agent: Agent; client: string; deps: McpDeps }
interface Tool { name: string; scope: Scope; description: string; inputSchema: Obj; run: (a: Obj, c: Ctx) => Promise<unknown> }

export interface McpDeps {
  sql: Sql;
  archive: ArchiveDeps;
  bunny: Bunny | null;
  fetchFn?: typeof fetch;
  archiveTimeoutMs?: number;
}

const SLUG = "^[a-z]{2,20}:[a-z0-9][a-z0-9._-]{0,120}$";
const PLATFORMS = ["facebook", "instagram", "threads", "x", "linkedin", "tiktok", "youtube"];
const str = (max: number, extra: Obj = {}) => ({ type: "string", maxLength: max, ...extra });
const obj = (properties: Obj, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

// 客戶端識別：優先看 X-KB-Client 標頭（cc、grok…），沒帶才從 User-Agent 猜
function clientOf(req: Request, agentName: string): string {
  const h = (req.headers.get("x-kb-client") ?? "").trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9-]{0,19}$/.test(h)) return h;
  const ua = (req.headers.get("user-agent") ?? "").toLowerCase();
  if (ua.includes("claude")) return "Claude Code";
  if (ua.includes("grok") || ua.includes("xai")) return "Grok Bot";
  // 介面只有一格驗證、帶不了標頭的 Grok Bot：通行碼名稱是 grok 開頭就記成 grok
  if (/^grok/i.test(agentName)) return "grok";
  return agentName;
}

// 每一次寫入都留一筆（誰、用什麼、寫了什麼），老闆查得到
async function recordWrite(c: Ctx, action: string, target: string, slug: string | null = null, refId: number | null = null) {
  await c.sql`insert into knowledge.agent_writes (agent_name, agent_client, action, target, slug, ref_id)
              values (${c.agent.agent_name}, ${c.client}, ${action}, ${target}, ${slug}, ${refId})`;
}

async function logTask(c: Ctx, task: string, result: string, slugs: string[] = [], findings: string | null = null,
                       extra: { assigned_by?: string | null; status?: string; not_done?: string | null } = {}): Promise<number> {
  const [r] = await c.sql`insert into knowledge.task_log (agent, client, task, findings, result, entry_slugs, assigned_by, status, not_done)
              values (${c.agent.agent_name}, ${c.client}, ${task}, ${findings}, ${result}, ${slugs},
                      ${extra.assigned_by ?? null}, ${extra.status ?? "done"}, ${extra.not_done ?? null}) returning id`;
  return Number(r.id);
}

async function linkCards(c: Ctx, from: string, to: string, type: string, note: string | null = null): Promise<boolean> {
  const [t] = await c.sql`select code from knowledge.relation_types where code = ${type}`;
  if (!t) {
    const all = await c.sql`select code, name_zh from knowledge.relation_types order by sort`;
    throw new HttpError(400, `沒有「${type}」這種關聯，只能用：${all.map((x: Obj) => `${x.code}（${x.name_zh}）`).join("、")}`);
  }
  if (from === to) throw new HttpError(400, "不能連到自己");
  const found = await c.sql`select slug from knowledge.entries where slug in (${from}, ${to})`;
  for (const s of [from, to]) {
    if (!found.some((x: Obj) => x.slug === s)) throw new HttpError(404, `找不到 ${s} 這張卡；實體（人、專案、工具、主題）也要先建一張卡`);
  }
  const [r] = await c.sql`insert into knowledge.relations (from_slug, to_slug, rel_type, note, created_by)
                          values (${from}, ${to}, ${type}, ${note}, ${c.agent.agent_name})
                          on conflict (from_slug, to_slug, rel_type) do update set note = coalesce(excluded.note, knowledge.relations.note)
                          returning id, (xmax = 0) as created`;
  await recordWrite(c, "link_resources", "relations", from, Number(r.id));
  return r.created;
}

const DRIVE_BY_AI_HINT = "用 drive_backup_pending 拿內容，用你自己的 Google 雲端硬碟連接器存好，再呼叫 drive_backup_done。你沒有雲端硬碟連接器的話，跟交辦的人說一聲就好，不用硬做。";
const DRIVE_FILE_ID = "^[A-Za-z0-9_-]{10,200}$";

async function archiveSoon(c: Ctx, slugs: string[]): Promise<ArchiveResult | { note: string }> {
  const timeout = c.deps.archiveTimeoutMs ?? 12_000;
  const t = new Promise<{ note: string }>((r) => setTimeout(() => r({ note: "存檔還在跑，archive-worker 會在 10 分鐘內補完" }), timeout));
  try { return await Promise.race([runArchive(c.sql, c.deps.archive, { slugs }), t]); }
  catch (e) { return { note: `存檔稍後補做：${safeMessage(e)}` }; }
}

function archiveSummary(r: ArchiveResult | { note: string }): Obj {
  if ("note" in r) return { 存檔: r.note };
  return {
    向量: r.embed_error ? `稍後補算（${r.embed_error}）` : `已算 ${r.embedded} 段`,
    雲端硬碟: r.drive_by_ai
      ? (r.drive_pending ? `還沒備份（${r.drive_pending} 張）：${DRIVE_BY_AI_HINT}` : "沒有要更新的")
      : r.drive_error ? `稍後補存（${r.drive_error}）` : (r.drive_saved ? "已備份到「中央知識庫」資料夾" : "沒有要更新的"),
  };
}

async function upsertCard(c: Ctx, a: Obj): Promise<{ slug: string; created: boolean }> {
  const slug = String(a.slug ?? "");
  if (!new RegExp(SLUG).test(slug)) throw new HttpError(400, "slug 要像 sop:refund-flow（種類:小寫英數-）");
  const dept = String(a.department ?? "general");
  const [d] = await c.sql`select code from knowledge.departments where code = ${dept}`;
  if (!d) throw new HttpError(400, `沒有 ${dept} 這個部門，先用 list_departments 看有哪些，或請有 write 權限的 AI 用 add_department 新增`);
  const tags = Array.isArray(a.tags) ? (a.tags as unknown[]).map(String).slice(0, 20) : [];
  // 限閱：沒帶 sensitivity 就沿用原本的值（不會不小心把限閱卡降成一般卡）；限閱卡只有 admin 能改
  const [cur] = await c.sql`select sensitivity from knowledge.entries where slug = ${slug}`;
  const isAdmin = c.agent.scopes.includes("admin");
  if (cur?.sensitivity === "restricted" && !isAdmin) throw new HttpError(403, "這張是限閱卡，只有 admin 權限能改");
  if (a.sensitivity !== undefined && !["normal", "restricted"].includes(String(a.sensitivity))) throw new HttpError(400, "sensitivity 只能是 normal 或 restricted");
  const sensitivity = String(a.sensitivity ?? cur?.sensitivity ?? "normal");
  const [row] = await c.sql`
    insert into knowledge.entries (slug, kind, title, summary, content, department, project, tags, source_url, sensitivity, status, created_by, updated_by)
    values (${slug}, ${String(a.kind ?? slug.split(":")[0])}, ${String(a.title ?? "")}, ${a.summary ?? null}, ${a.content ?? null},
            ${dept}, ${a.project ?? null}, ${tags}, ${a.source_url ?? null}, ${sensitivity},
            ${String(a.status ?? "active")}, ${c.agent.agent_name}, ${c.agent.agent_name})
    on conflict (slug) do update set kind = excluded.kind, title = excluded.title, summary = excluded.summary, content = excluded.content,
      department = excluded.department, project = excluded.project, tags = excluded.tags, source_url = excluded.source_url,
      sensitivity = excluded.sensitivity, status = excluded.status, updated_by = excluded.updated_by
    returning slug, (xmax = 0) as created`;
  return row;
}

const TOOLS: Tool[] = [
  // ---------- read ----------
  {
    name: "search_resources", scope: "read",
    description: "用關鍵字搜尋知識卡（標題、摘要、內容、標籤）。空白隔開的每個詞都要出現。回傳 slug，用 get_resource 讀全文。",
    inputSchema: obj({ query: str(200, { minLength: 1 }), kind: str(20), department: str(31), limit: { type: "integer", minimum: 1, maximum: 50 } }, ["query"]),
    run: async (a, c) => ({ items: await c.sql`select * from knowledge.search(${String(a.query)}, ${a.kind ?? null}, ${a.department ?? null}, ${Number(a.limit ?? 10)})` }),
  },
  {
    name: "get_resource", scope: "read",
    description: "用 slug 讀一張知識卡的全文。",
    inputSchema: obj({ slug: str(140, { pattern: SLUG }) }, ["slug"]),
    run: async (a, c) => {
      const [e] = await c.sql`select slug, kind, title, summary, content, department, project, tags, source_url, status, sensitivity, updated_by, updated_at
                              from knowledge.entries where slug = ${String(a.slug)}`;
      if (!e) throw new HttpError(404, "找不到這張卡");
      if (e.sensitivity === "restricted" && !c.agent.scopes.includes("admin")) throw new HttpError(403, "這張是限閱卡，需要 admin 權限");
      const [f] = await c.sql`select url, size_bytes, content_type from knowledge.files where entry_slug = ${e.slug} limit 1`;
      return { ...e, ...(f ? { file: f } : {}) };
    },
  },
  {
    name: "semantic_search", scope: "read",
    description: "用意思搜尋（向量＋關鍵字混合）。適合口語問題、同義詞，或 search_resources 找不到時。回傳相關段落和 slug。限閱卡不會出現。",
    inputSchema: obj({ query: str(500, { minLength: 1 }), limit: { type: "integer", minimum: 1, maximum: 30 } }, ["query"]),
    run: async (a, c) => {
      let vector: string | null = null, warning: string | undefined;
      try { vector = toVectorLiteral((await embedTexts([String(a.query)], c.deps.archive.openaiKey, c.deps.fetchFn))[0]); }
      catch (e) { warning = `語意向量暫時不能用，只用關鍵字：${safeMessage(e)}`; }
      const items = await c.sql`select * from knowledge.rag_search(${String(a.query)}, ${vector}::extensions.vector, ${Number(a.limit ?? 8)})`;
      return { mode: vector ? "hybrid" : "keyword", ...(warning ? { warning } : {}), items };
    },
  },
  {
    name: "list_departments", scope: "read",
    description: "列出所有部門（小鎮上每個部門一棟樓）和各部門的卡片數。",
    inputSchema: obj({}),
    run: async (_a, c) => ({ departments: await c.sql`select d.code, d.name_zh, (select count(*)::int from knowledge.entries e where e.department = d.code) as cards
                                                      from knowledge.departments d order by d.sort, d.code` }),
  },
  {
    name: "town_stats", scope: "read",
    description: "小鎮看板用：每個部門的卡片數和最近 7 天的忙碌程度。只回數字，不回標題或內容。",
    inputSchema: obj({}),
    run: async (_a, c) => (await c.sql`select knowledge.town_stats() as s`)[0].s,
  },
  {
    name: "list_relation_types", scope: "read",
    description: "知識圖譜能用的關聯種類（固定幾種，不要自己發明新的），和建議的實體卡種類。",
    inputSchema: obj({}),
    run: async (_a, c) => ({
      relation_types: await c.sql`select code, name_zh, inverse_zh, description from knowledge.relation_types order by sort`,
      entity_kinds: (await c.sql`select value from knowledge.settings where key = 'entity_kinds'`)[0]?.value ?? [],
    }),
  },
  {
    name: "get_graph", scope: "read",
    description: "看一張卡周圍的知識圖譜：連到哪些卡、是什麼關聯（depth 1 或 2 層）。開工前查相關脈絡很好用。",
    inputSchema: obj({ slug: str(140, { pattern: SLUG }), depth: { type: "integer", minimum: 1, maximum: 2 } }, ["slug"]),
    run: async (a, c) => {
      const [g] = await c.sql`select knowledge.graph_neighbors(${String(a.slug)}, ${Number(a.depth ?? 1)}) as g`;
      if (!g.g) throw new HttpError(404, "找不到這張卡（或它是限閱卡）");
      return g.g;
    },
  },
  {
    name: "graph_health", scope: "read",
    description: "知識圖譜健康檢查：還沒有任何關聯的卡（孤兒卡）、標成重複待合併的卡、各種關聯的數量。整理知識庫時先看這個。",
    inputSchema: obj({}),
    run: async (_a, c) => (await c.sql`select knowledge.graph_health() as h`)[0].h,
  },
  {
    name: "export_cards", scope: "read",
    description: "分頁匯出所有一般卡片（含關聯），給 scripts/kb-export.mjs 寫成 markdown 資料夾，再用 graphify 畫整個知識圖譜。限閱卡不匯出。",
    inputSchema: obj({ after: str(140), limit: { type: "integer", minimum: 1, maximum: 500 } }),
    run: async (a, c) => (await c.sql`select knowledge.graph_export(${String(a.after ?? "")}, ${Number(a.limit ?? 200)}) as x`)[0].x,
  },
  {
    name: "archive_status", scope: "read",
    description: "三處存檔的狀態：卡片數、還沒算向量的段落、還沒備份到 Google 雲端硬碟的卡片、Bunny 檔案數。",
    inputSchema: obj({}),
    run: async (_a, c) => (await c.sql`select knowledge.archive_status() as s`)[0].s,
  },
  {
    name: "list_files", scope: "read",
    description: "列出存在 Bunny 的檔案（檔名、大小、公開網址、對應的卡片）。",
    inputSchema: obj({ folder: str(40), limit: { type: "integer", minimum: 1, maximum: 200 } }),
    run: async (a, c) => ({
      files: a.folder
        ? await c.sql`select folder, filename, url, size_bytes, content_type, entry_slug, created_at from knowledge.files where folder = ${String(a.folder)} order by created_at desc limit ${Number(a.limit ?? 50)}`
        : await c.sql`select folder, filename, url, size_bytes, content_type, entry_slug, created_at from knowledge.files order by created_at desc limit ${Number(a.limit ?? 50)}`,
    }),
  },
  // ---------- write ----------
  {
    name: "register_resource", scope: "write",
    description: "新增或更新一張知識卡（同 slug 就覆蓋）。寫入後會自動算向量（語意搜尋用）。雲端硬碟備份：回覆的「雲端硬碟」如果說還沒備份，就照它說的用 drive_backup_pending 和你的雲端硬碟連接器存到「中央知識庫/<部門>/」。不要寫金鑰、通行碼、密碼或客戶個資。",
    inputSchema: obj({
      slug: str(140, { pattern: SLUG, description: "種類:名稱，例如 sop:refund-flow、log:setup-part3" }),
      title: str(300, { minLength: 1 }), kind: str(20, { description: "doc／sop／note／log／file…，不填就用 slug 冒號前面那段" }),
      department: str(31, { description: "部門代號，用 list_departments 查" }), summary: str(2000), content: str(200000),
      tags: { type: "array", items: str(40), maxItems: 20 }, project: str(100), source_url: str(1000),
      sensitivity: { type: "string", enum: ["normal", "restricted"], description: "restricted＝限閱：不算向量、不備份到雲端硬碟。更新時不填就沿用原本的值；限閱卡只有 admin 能改，要降回 normal 也要明確填" },
      status: { type: "string", enum: ["active", "unverified", "draft", "outdated"], description: "active 確認過；unverified 推測或還沒查證；outdated 過時（不要刪卡，改成 outdated）" },
      relations: {
        type: "array", maxItems: 20, description: "這張卡和其他卡的關聯（知識圖譜）。type 用 list_relation_types 查，to 是另一張卡的 slug（要已經存在）",
        items: obj({ type: str(30), to: str(140, { pattern: SLUG }), note: str(300) }, ["type", "to"]),
      },
    }, ["slug", "title"]),
    run: async (a, c) => {
      const row = await upsertCard(c, a);
      await recordWrite(c, row.created ? "register_resource.create" : "register_resource.update", "entries", row.slug);
      const linked: string[] = [], link_errors: string[] = [];
      for (const r of Array.isArray(a.relations) ? (a.relations as Obj[]) : []) {
        try { await linkCards(c, row.slug, String(r.to), String(r.type), r.note ? String(r.note) : null); linked.push(`${r.type} → ${r.to}`); }
        catch (e) { link_errors.push(e instanceof HttpError ? e.message : safeMessage(e)); }
      }
      const [n] = await c.sql`select count(*)::int as n from knowledge.relations where from_slug = ${row.slug} or to_slug = ${row.slug}`;
      return {
        slug: row.slug, created: row.created, ...archiveSummary(await archiveSoon(c, [row.slug])),
        ...(linked.length ? { 關聯: linked } : {}), ...(link_errors.length ? { 關聯沒建成: link_errors } : {}),
        ...(n.n === 0 ? { 提醒: "這張卡還沒有任何關聯。用 link_resources 把它連到相關的人、專案、工具或主題卡，知識圖譜才不會亂。" } : {}),
      };
    },
  },
  {
    name: "log_task", scope: "write",
    description: "做完一件事就回報一筆（老闆在小鎮「回報牆」看得到）：誰交辦、做了什麼、結果、哪些沒做完或沒驗證，以及寫了哪些卡。只寫回知識庫不算回報完成，也要在對話裡跟交辦的人說。",
    inputSchema: obj({
      task: str(500, { minLength: 1, description: "做了什麼" }), assigned_by: str(100, { description: "誰交辦的（老闆、某位同事、排程）" }),
      status: { type: "string", enum: ["done", "partial", "blocked", "failed"] },
      result: str(2000, { description: "結果" }), not_done: str(2000, { description: "沒做完、沒驗證、要別人接手的部分" }),
      findings: str(5000), entry_slugs: { type: "array", items: str(140), maxItems: 20 },
    }, ["task", "result"]),
    run: async (a, c) => {
      const id = await logTask(c, String(a.task), String(a.result ?? ""), Array.isArray(a.entry_slugs) ? (a.entry_slugs as string[]) : [],
        a.findings ? String(a.findings) : null,
        { assigned_by: a.assigned_by ? String(a.assigned_by) : null, status: String(a.status ?? "done"), not_done: a.not_done ? String(a.not_done) : null });
      await recordWrite(c, "log_task", "task_log", null, id);
      return { ok: true, id, 提醒: "記得也在對話裡跟交辦的人回報結果" };
    },
  },
  {
    name: "link_resources", scope: "write",
    description: "在兩張卡之間加一條關聯（知識圖譜的邊），例如 sop:refund-flow「屬於」project:customer-service。關聯種類只能用 list_relation_types 列出的那幾種。兩張卡都要先存在；人、專案、工具、主題這種實體也各自建一張卡（person:、project:、tool:、topic:）。",
    inputSchema: obj({ from: str(140, { pattern: SLUG }), to: str(140, { pattern: SLUG }), type: str(30), note: str(300) }, ["from", "to", "type"]),
    run: async (a, c) => ({ created: await linkCards(c, String(a.from), String(a.to), String(a.type), a.note ? String(a.note) : null) }),
  },
  {
    name: "unlink_resources", scope: "write",
    description: "拿掉一條關聯（連錯了才用）。",
    inputSchema: obj({ from: str(140, { pattern: SLUG }), to: str(140, { pattern: SLUG }), type: str(30) }, ["from", "to", "type"]),
    run: async (a, c) => {
      const [r] = await c.sql`delete from knowledge.relations where from_slug = ${String(a.from)} and to_slug = ${String(a.to)} and rel_type = ${String(a.type)} returning id`;
      if (!r) throw new HttpError(404, "沒有這條關聯");
      await recordWrite(c, "unlink_resources", "relations", String(a.from), Number(r.id));
      return { ok: true };
    },
  },
  {
    name: "add_department", scope: "write",
    description: "新增一個部門（小鎮會多一棟樓）。code 用小寫英文，name_zh 用中文名稱。",
    inputSchema: obj({ code: str(31, { pattern: "^[a-z][a-z0-9-]{0,30}$" }), name_zh: str(20, { minLength: 1 }) }, ["code", "name_zh"]),
    run: async (a, c) => {
      await c.sql`insert into knowledge.departments (code, name_zh) values (${String(a.code)}, ${String(a.name_zh)})
                  on conflict (code) do update set name_zh = excluded.name_zh`;
      await recordWrite(c, "add_department", "departments", null);
      return { ok: true };
    },
  },
  {
    name: "upload_file", scope: "write",
    description: "把檔案存到 Bunny（學員自己的雲端空間），並自動建一張 file 卡片（含公開網址），卡片一樣會算向量、備份到 Google 雲端硬碟。給 content_base64（4 MB 內）或公開的 https source_url。本機大檔案改用 HTTP 上傳：curl --upload-file 檔案 -H \"Authorization: Bearer $KNOWLEDGE_MCP_TOKEN\" \"<MCP 網址>/files/<folder>/<filename>?title=標題&department=部門\"。同名檔案會被拒絕，不會覆蓋。",
    inputSchema: obj({
      folder: str(40, { pattern: "^[a-z0-9][a-z0-9-]{0,39}$", description: "例如 uploads、post-images" }),
      filename: str(140, { description: "日期-名稱.副檔名，例如 2026-12-14-refund-flow.pdf" }),
      title: str(300, { minLength: 1 }), department: str(31), summary: str(2000),
      content_base64: str(5_600_000), source_url: str(2000, { pattern: "^https://" }),
    }, ["folder", "filename", "title"]),
    run: async (a, c) => {
      if (!c.deps.bunny) throw new HttpError(503, "Bunny 還沒設定（BUNNY_STORAGE_ZONE／BUNNY_STORAGE_KEY／BUNNY_CDN_BASE）");
      let bytes: Uint8Array;
      if (typeof a.content_base64 === "string" && a.content_base64) {
        try { bytes = Uint8Array.from(atob(a.content_base64.replace(/\s+/g, "")), (ch) => ch.charCodeAt(0)); }
        catch { throw new HttpError(400, "content_base64 不是正確的 base64"); }
      } else if (typeof a.source_url === "string") {
        c.deps.bunny.check(a.folder, a.filename);
        bytes = await c.deps.bunny.fetchUrl(a.source_url);
      } else throw new HttpError(400, "要給 content_base64 或 source_url");
      return await storeFile(c, String(a.folder), String(a.filename), bytes, a);
    },
  },
  {
    name: "add_pending", scope: "write",
    description: "新增一筆「待老闆決定」的事。只能新增，不能幫老闆決定。",
    inputSchema: obj({ title: str(200, { minLength: 1 }), description: str(2000), options: { type: "array", items: str(100), maxItems: 6 }, due_at: str(40, { description: "ISO 時間，例如 2026-12-20T18:00:00+08:00" }) }, ["title"]),
    run: async (a, c) => {
      const [r] = await c.sql`insert into public.boss_pending (title, description, options, due_at, proposed_by)
                              values (${String(a.title)}, ${a.description ?? null}, ${Array.isArray(a.options) ? (a.options as string[]) : []},
                                      ${a.due_at ? new Date(String(a.due_at)) : null}, ${c.agent.agent_name}) returning id`;
      await recordWrite(c, "add_pending", "boss_pending", null, Number(r.id));
      return { id: r.id };
    },
  },
  {
    name: "add_draft", scope: "write",
    description: "新增一篇貼文草稿到發文月曆（狀態一定是 draft，要老闆在小鎮核准才會排程）。圖片要先用 upload_file 放到 Bunny，再把網址填 image_url。",
    inputSchema: obj({
      platform: { type: "string", enum: PLATFORMS }, zernio_account_id: str(100), content: str(10000, { minLength: 1 }),
      image_url: str(2000, { pattern: "^https://" }), scheduled_at: str(40, { description: "ISO 時間，台北時間請帶 +08:00" }),
    }, ["platform", "content"]),
    run: async (a, c) => {
      const [r] = await c.sql`insert into public.drafts (platform, zernio_account_id, content, image_url, scheduled_at, status, created_by)
                              values (${String(a.platform)}, ${a.zernio_account_id ?? null}, ${String(a.content)}, ${a.image_url ?? null},
                                      ${a.scheduled_at ? new Date(String(a.scheduled_at)) : null}, 'draft', ${c.agent.agent_name}) returning id`;
      await recordWrite(c, "add_draft", "drafts", null, Number(r.id));
      return { id: r.id, status: "draft", note: "要老闆在小鎮發文月曆按「核准排程」才會送出" };
    },
  },
  {
    name: "add_reply_for_approval", scope: "write",
    description: "新增一則待審的社群回覆（留言或私訊）。只是放進審批中心，不會送出。",
    inputSchema: obj({
      kind: { type: "string", enum: ["comment", "dm"] }, platform: { type: "string", enum: PLATFORMS }, zernio_account_id: str(100),
      target_name: str(200), original_text: str(5000, { minLength: 1 }), original_ref: str(200, { minLength: 1, description: "Zernio 的留言或對話 ID" }),
      ai_reply: str(5000),
    }, ["kind", "platform", "original_text", "original_ref"]),
    run: async (a, c) => {
      const [r] = await c.sql`insert into public.reply_approvals (kind, platform, zernio_account_id, target_name, original_text, original_ref, ai_reply)
                              values (${String(a.kind)}, ${String(a.platform)}, ${a.zernio_account_id ?? null}, ${a.target_name ?? null},
                                      ${String(a.original_text)}, ${String(a.original_ref)}, ${a.ai_reply ?? null})
                              on conflict (platform, original_ref) do nothing returning id`;
      if (!r) return { ok: false, note: "這則已經在審批中心了" };
      await recordWrite(c, "add_reply_for_approval", "reply_approvals", null, Number(r.id));
      return { id: r.id };
    },
  },
  {
    name: "draft_reply", scope: "write",
    description: "幫一筆待審回覆寫擬回覆（只限 pending 或 failed）。不會送出。",
    inputSchema: obj({ id: { type: "integer", minimum: 1 }, ai_reply: str(5000, { minLength: 1 }) }, ["id", "ai_reply"]),
    run: async (a, c) => {
      const r = await c.sql`update public.reply_approvals set ai_reply = ${String(a.ai_reply)} where id = ${Number(a.id)} and status in ('pending','failed')`;
      if (!r.count) throw new HttpError(409, "找不到，或這則已經處理過");
      await recordWrite(c, "draft_reply", "reply_approvals", null, Number(a.id));
      return { ok: true };
    },
  },
  {
    name: "record_metric", scope: "write",
    description: "寫一天的社群數據（同一天、同平台、同帳號會覆蓋）。",
    inputSchema: obj({
      day: str(10, { pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), platform: str(20), account: str(100),
      followers: { type: "integer", minimum: 0 }, reach: { type: "integer", minimum: 0 }, engagement: { type: "integer", minimum: 0 }, posts: { type: "integer", minimum: 0 },
    }, ["day", "platform", "account"]),
    run: async (a, c) => {
      await c.sql`insert into public.platform_daily_metrics (day, platform, account, followers, reach, engagement, posts, source)
                  values (${String(a.day)}, ${String(a.platform)}, ${String(a.account)}, ${a.followers ?? null}, ${a.reach ?? null},
                          ${a.engagement ?? null}, ${a.posts ?? null}, ${c.agent.agent_name})
                  on conflict (day, platform, account) do update set followers = excluded.followers, reach = excluded.reach,
                    engagement = excluded.engagement, posts = excluded.posts, source = excluded.source, updated_at = now()`;
      await recordWrite(c, "record_metric", "platform_daily_metrics", null);
      return { ok: true };
    },
  },
  {
    name: "record_expense", scope: "write",
    description: "記一筆 AI 支出（工具名稱、金額、幣別、用途）。",
    inputSchema: obj({
      day: str(10, { pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), tool_name: str(100, { minLength: 1 }), amount: { type: "number", minimum: 0 },
      currency: str(3, { pattern: "^[A-Z]{3}$" }), purpose: str(500),
    }, ["tool_name", "amount"]),
    run: async (a, c) => {
      const [r] = await c.sql`insert into public.ai_expenses (day, tool_name, amount, currency, purpose)
                              values (${a.day ? String(a.day) : new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)},
                                      ${String(a.tool_name)}, ${Number(a.amount)}, ${String(a.currency ?? "TWD")}, ${a.purpose ?? null}) returning id`;
      await recordWrite(c, "record_expense", "ai_expenses", null, Number(r.id));
      return { id: r.id };
    },
  },
  {
    name: "drive_backup_pending", scope: "write",
    description: "列出還沒備份到 Google 雲端硬碟的卡片（已經寫好的 markdown）。用你自己的 Google 雲端硬碟連接器，把每張存到「中央知識庫/<folder>/<filename>」（資料夾沒有就建；drive_file_id 有值就更新那個檔，不要另存新檔），存完呼叫 drive_backup_done。to_trash 是限閱或已刪除卡片的舊備份，請丟進垃圾桶。",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 10 } }),
    run: async (a, c) => {
      if (c.deps.archive.drive) return { note: "這個知識庫由伺服器自動備份到雲端硬碟，不用手動存。" };
      const limit = Math.min(Math.max(Math.trunc(Number(a.limit ?? 3)) || 3, 1), 10);
      const rows = await c.sql`
        select e.*, e.updated_at::text as updated_at_raw, a.updated_at::text as state_raw, d.name_zh as department_name, a.drive_file_id
          from knowledge.archive_state a
          join knowledge.entries e on e.id = a.entry_id join knowledge.departments d on d.code = e.department
         where a.needs_drive and e.sensitivity = 'normal' order by a.updated_at limit ${limit}`;
      const cards = [];
      for (const e of rows) {
        e.relations = await cardRelations(c.sql, e.slug);
        cards.push({ slug: e.slug, folder: driveFolderName(e), filename: driveFileName(e.slug), drive_file_id: e.drive_file_id ?? null,
          version: `${e.updated_at_raw}|${e.state_raw}`, markdown: cardMarkdown(e) });
      }
      const trash = await c.sql`select drive_file_id from knowledge.drive_trash order by created_at limit 50`;
      const [p] = await c.sql`select count(*)::int as n from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id where a.needs_drive and e.sensitivity = 'normal'`;
      return { root_folder: DRIVE_ROOT_NAME, cards, to_trash: trash.map((t: Obj) => t.drive_file_id), remaining: Math.max(p.n - cards.length, 0) };
    },
  },
  {
    name: "drive_backup_done", scope: "write",
    description: "回報雲端硬碟備份結果：saved 是存好的卡（slug、存好後的檔案 ID、drive_backup_pending 給的 version），trashed 是已丟進垃圾桶的檔案 ID。卡片在你存檔的期間又被改過的話會留在待備份，下次再存。",
    inputSchema: obj({
      saved: { type: "array", maxItems: 20, items: obj({ slug: str(140, { pattern: SLUG }), drive_file_id: str(200, { pattern: DRIVE_FILE_ID, description: "Google 雲端硬碟的檔案 ID（不是網址）" }), version: str(120) }, ["slug", "drive_file_id", "version"]) },
      trashed: { type: "array", maxItems: 50, items: str(200, { pattern: DRIVE_FILE_ID }) },
    }),
    run: async (a, c) => {
      if (c.deps.archive.drive) throw new HttpError(400, "這個知識庫由伺服器自動備份到雲端硬碟，不用回報。");
      const done: string[] = [], stale: string[] = [];
      const fileId = new RegExp(DRIVE_FILE_ID);
      const saved = (Array.isArray(a.saved) ? a.saved : []).slice(0, 20) as Obj[];
      const trashed = (Array.isArray(a.trashed) ? a.trashed : []).slice(0, 50).map(String);
      for (const id of [...saved.map((s) => String(isObj(s) ? s.drive_file_id : "")), ...trashed]) {
        if (!fileId.test(id)) throw new HttpError(400, "drive_file_id 要填 Google 雲端硬碟的檔案 ID（一串英數字），不是網址或檔名");
      }
      for (const s of saved) {
        const [cardVer, stateVer] = String(s.version).split("|");
        const r = await c.sql`update knowledge.archive_state a set needs_drive = false, drive_file_id = ${String(s.drive_file_id)},
                                drive_synced_at = now(), drive_error = null, attempts = 0
                               from knowledge.entries e
                              where e.id = a.entry_id and e.slug = ${String(s.slug)} and e.sensitivity = 'normal'
                                and e.updated_at::text = ${cardVer ?? ""} and a.updated_at::text = ${stateVer ?? ""}`;
        if (r.count) { done.push(String(s.slug)); await recordWrite(c, "drive_backup_done", "archive_state", String(s.slug)); }
        else stale.push(String(s.slug));
      }
      const t = trashed.length ? await c.sql`delete from knowledge.drive_trash where drive_file_id = any(${trashed})` : { count: 0 };
      const [p] = await c.sql`select count(*)::int as n from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id where a.needs_drive and e.sensitivity = 'normal'`;
      return { 已備份: done, 期間又被改過要重存: stale, 垃圾桶已清: t.count, remaining: p.n };
    },
  },
  // ---------- admin ----------
  {
    name: "register_token", scope: "admin",
    description: "登記一組新的 AI 通行碼（例如 Grok Bot）。只收指紋（npm run make-token 印出的 64 個字），不收通行碼本身；只能給 read 或 read＋write，不能給 admin。只有老闆本人的通行碼（owner）能用。",
    inputSchema: obj({
      name: str(40, { pattern: "^[a-z0-9][a-z0-9-]{1,39}$", description: "名稱用 <AI>-<電腦>，例如 grok-bot-office" }),
      fingerprint: str(64, { pattern: "^[0-9a-f]{64}$" }),
      scopes: { type: "array", items: { type: "string", enum: ["read", "write"] }, maxItems: 2 },
      note: str(200),
    }, ["name", "fingerprint"]),
    run: async (a, c) => {
      if (c.agent.role !== "owner") throw new HttpError(403, "只有老闆本人的通行碼（owner）能登記新的通行碼");
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(String(a.name ?? ""))) throw new HttpError(400, "name 只能用小寫英數和 -，例如 grok-bot-office");
      if (!/^[0-9a-f]{64}$/.test(String(a.fingerprint ?? ""))) throw new HttpError(400, "fingerprint 要是 npm run make-token 印出的 64 個字（指紋），不是通行碼本身");
      const asked = Array.isArray(a.scopes) ? (a.scopes as unknown[]).map(String) : [];
      if (asked.some((s) => s !== "read" && s !== "write")) throw new HttpError(400, "這裡只能給 read 或 write；admin 只給老闆本人的 Claude Code");
      const scopes = asked.length ? (asked.includes("write") ? ["read", "write"] : ["read"]) : ["read", "write"];
      const [dup] = await c.sql`select agent_name from knowledge.agent_tokens where token_sha256 = ${String(a.fingerprint)}`;
      if (dup) throw new HttpError(409, `這個指紋已經登記過了（${dup.agent_name}）`);
      const [t] = await c.sql`insert into knowledge.agent_tokens (agent_name, token_sha256, role, scopes, note)
                              values (${String(a.name)}, ${String(a.fingerprint)}, 'agent', ${scopes}, ${a.note ? String(a.note) : `由 ${c.agent.agent_name} 登記`}) returning id`;
      await c.sql`insert into knowledge.admin_audit (actor, action, target, detail)
                  values (${`mcp:${c.agent.agent_name}`}, 'token.issue', ${String(a.name)}, ${c.sql.json({ scopes, role: "agent" })})`;
      return { id: Number(t.id), agent_name: a.name, scopes, 下一步: "把通行碼貼到那個 AI 的 MCP 設定（驗證欄填 Bearer <通行碼>），開新對話測試。" };
    },
  },
  {
    name: "archive_now", scope: "admin",
    description: "立刻補做存檔：算還沒算的向量；伺服器有 Google 金鑰（舊版做法）時，也把還沒備份的卡片寫到 Google 雲端硬碟。平常 archive-worker 每 10 分鐘會自己跑。",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 500 } }),
    run: async (a, c) => await runArchive(c.sql, c.deps.archive, { limit: Number(a.limit ?? 100) }),
  },
];

async function storeFile(c: Ctx, folder: string, filename: string, bytes: Uint8Array, meta: Obj) {
  const up = await c.deps.bunny!.put(folder, filename, bytes);
  const slug = `file:${filename.slice(0, 120)}`;
  const content = [`檔案網址：${up.url}`, `大小：${up.size} bytes`, `類型：${up.content_type ?? "未知"}`, `sha256：${up.sha256}`,
    meta.summary ? `\n${meta.summary}` : ""].join("\n");
  const card = await upsertCard(c, { slug, kind: "file", title: meta.title, department: meta.department ?? "general", summary: meta.summary ?? null, content, source_url: up.url });
  await c.sql`insert into knowledge.files (folder, filename, url, size_bytes, sha256, content_type, entry_slug, uploaded_by)
              values (${folder}, ${filename}, ${up.url}, ${up.size}, ${up.sha256}, ${up.content_type ?? null}, ${card.slug}, ${c.agent.agent_name})`;
  await recordWrite(c, "upload_file", "files", card.slug);
  return { url: up.url, size: up.size, slug: card.slug, Bunny: "已存", ...archiveSummary(await archiveSoon(c, [card.slug])) };
}

// viewer（例如小鎮看板用的通行碼）只能看數字，不管 scopes 怎麼設
const VIEWER_TOOLS = ["town_stats"];
const allowed = (t: { name: string; scope: Scope }, a: Agent) =>
  (a.role !== "viewer" || VIEWER_TOOLS.includes(t.name)) && a.scopes.includes(t.scope) && !a.denied_tools.includes(t.name);

// 外部整合的工具分兩種：只讀（查、列、看）和會改東西（發文、寄信、刪除、付款…）。
// 分不出來的一律當成會改東西。會改東西的工具要同時：老闆在管理後台對這個整合打開「允許會改東西的工具」、通行碼有 write 權限。
const WRITE_WORDS = new Set(["create", "update", "edit", "delete", "remove", "publish", "unpublish", "send", "post", "reply", "comment",
  "retry", "upload", "cross", "approve", "reject", "pay", "charge", "transfer", "invite", "share", "set", "write", "put", "patch", "move",
  "rename", "dismiss", "reconnect", "call", "run", "execute", "exec", "submit", "schedule", "cancel", "archive", "restore", "add", "insert",
  "import", "trigger", "deploy", "apply", "merge", "purchase", "buy", "order", "refund", "generate", "save", "modify", "assign", "close",
  "open", "start", "stop", "enable", "disable", "grant", "revoke", "drop", "clear", "reset", "sync", "push", "like", "follow", "block", "ban"]);
const READ_WORDS = new Set(["get", "list", "search", "read", "show", "fetch", "find", "query", "describe", "lookup", "ask", "check", "count",
  "view", "validate", "overview", "status", "health", "stats", "analytics", "info", "docs", "doc", "timeline", "metrics", "preview",
  "structure", "contents", "question", "inspect", "browse", "explain", "summary", "summarize"]);
export function gatewayToolKind(t: Obj): "read" | "write" {
  const words = String(t.name ?? "").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+|(?<=[a-z])(?=[0-9])/).filter(Boolean);
  if (words.some((w) => WRITE_WORDS.has(w))) return "write";
  const ann = isObj(t.annotations) ? t.annotations : {};
  if (ann.destructiveHint === true) return "write";
  if (ann.readOnlyHint === true || words.some((w) => READ_WORDS.has(w))) return "read";
  return "write";
}

async function gatewayTools(sql: Sql, a: Agent): Promise<{ name: string; description: string; inputSchema: Obj; slug: string; tool: string }[]> {
  if (!a.connectors.length || !a.scopes.includes("read") || a.role === "viewer") return [];
  const rows = await sql`select slug, name, tools, allow_write_tools from knowledge.gateway_connectors where enabled and slug = any(${a.connectors})`;
  const out = [];
  for (const r of rows) {
    for (const t of Array.isArray(r.tools) ? r.tools : []) {
      const name = `${r.slug}__${t.name}`;
      if (a.denied_tools.includes(name)) continue;
      if (gatewayToolKind(t) === "write" && !(r.allow_write_tools === true && a.scopes.includes("write"))) continue;
      out.push({ name, slug: r.slug, tool: t.name, description: `［${r.name}］${t.description ?? ""}`.slice(0, 1000),
        inputSchema: isObj(t.inputSchema) ? t.inputSchema : { type: "object" } });
    }
  }
  return out;
}

async function callGateway(c: Ctx, slug: string, tool: string, args: unknown) {
  const [conn] = await c.sql`select slug, url, auth_type, header_name, header_prefix, oauth from knowledge.gateway_connectors where slug = ${slug} and enabled`;
  if (!conn) throw new HttpError(404, "這個整合不存在或已停用");
  let ok = false;
  try {
    const fetchFn = c.deps.fetchFn ?? fetch;
    const auth = await connectorAuth(c.sql, conn, fetchFn);
    const r = await createMcpClient({ url: conn.url, headerName: auth.headerName, headerValue: auth.headerValue, secrets: auth.secrets }, fetchFn).callTool(tool, args);
    ok = r.isError !== true;
    return r;
  } finally {
    await c.sql`insert into knowledge.gateway_calls (agent_name, client, slug, tool, ok) values (${c.agent.agent_name}, ${c.client}, ${slug}, ${tool}, ${ok})`;
  }
}

const INSTRUCTIONS = [
  "這是你的中央知識庫。所有 AI（Claude Code、Grok Bot…）都照這三步：",
  "1. 開工前先查：search_resources 或 semantic_search 找卡片，再用 get_graph 看相關的人、專案、工具。連不上要講出來，不要當作查過。",
  "2. 看懂再做：查到的卡要讀完（get_resource），弄懂之後才動手。",
  "3. 做完寫回並回報：用 register_resource 寫卡，並用 relations 或 link_resources 連到相關的實體卡（知識圖譜）；再用 log_task 回報（誰交辦、結果、沒做完的）。也要在對話裡跟交辦的人說，只寫回知識庫不算回報完成。",
  "卡片會自動算向量。雲端硬碟備份：寫卡的回覆如果說「還沒備份」，就用 drive_backup_pending 拿內容，用你自己的 Google 雲端硬碟連接器存到「中央知識庫」資料夾，再呼叫 drive_backup_done；你沒有雲端硬碟連接器就跟交辦的人說，不要當作備份過。",
  "檔案用 upload_file 存到 Bunny（有設定 Bunny 才能用；沒設定會直接說，這時把檔案放雲端硬碟，卡片的 source_url 寫檔案連結）。",
  "不要寫入金鑰、通行碼、密碼或個資（這類卡片標 restricted，只寫「在哪」，不寫值）。草稿和回覆只能新增，核准和發送只有老闆在小鎮上按。",
  "只寫確認過的事；推測的 status 設 unverified，過時的設 outdated，不要刪卡。跟專案有關就更新那張 project: 卡的進度（最近做了什麼、還剩什麼）。",
  "外部整合（工具名 代號__工具）是用授權那個帳號的身分在動作；會改東西的工具（發文、寄信、刪除、付款）預設關閉，就算看得到也要照核准流程，不要繞過草稿和審批。",
].join("\n");

export function createKnowledgeMcp(deps: McpDeps) {
  const sql = deps.sql;

  async function auth(req: Request): Promise<Agent | null> {
    const token = bearer(req);
    if (!token || token.length < 20) return null;
    const [a] = await sql`select * from knowledge.kb_agent_auth(${await sha256Hex(token)})`;
    return a ?? null;
  }

  async function rpc(msg: Obj, c: Ctx): Promise<Obj | null> {
    const id = msg.id;
    const isNotification = id === undefined || id === null;
    const ok = (result: unknown) => (isNotification ? null : { jsonrpc: "2.0", id, result });
    const err = (code: number, message: string) => (isNotification ? null : { jsonrpc: "2.0", id, error: { code, message } });
    const method = String(msg.method ?? "");
    const params = isObj(msg.params) ? msg.params : {};
    if (method === "initialize") {
      return ok({
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "knowledge-mcp", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    if (method.startsWith("notifications/")) return null;
    if (method === "ping") return ok({});
    if (method === "tools/list") {
      const own = TOOLS.filter((t) => allowed(t, c.agent)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
      const gw = (await gatewayTools(sql, c.agent)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
      return ok({ tools: [...own, ...gw] });
    }
    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const args = isObj(params.arguments) ? params.arguments : {};
      try {
        let result: unknown;
        const t = TOOLS.find((x) => x.name === name);
        if (t) {
          if (!allowed(t, c.agent)) throw new HttpError(403, `這組通行碼不能用 ${name}（需要 ${t.scope} 權限）`);
          result = await t.run(args, c);
        } else if (name.includes("__")) {
          const g = (await gatewayTools(sql, c.agent)).find((x) => x.name === name);
          if (!g) throw new HttpError(403, `這組通行碼不能用 ${name}`);
          return ok(await callGateway(c, g.slug, g.tool, args));
        } else {
          return err(-32602, `沒有這個工具：${name}`);
        }
        return ok({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        const message = e instanceof HttpError ? e.message : `伺服器錯誤：${safeMessage(e)}`;
        return ok({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    return err(-32601, `不支援的方法：${method}`);
  }

  return async function handle(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    const agent = await auth(req);
    if (!agent) return json(401, { error: "需要通行碼：Authorization: Bearer <通行碼>" }, { "WWW-Authenticate": "Bearer" });
    const c: Ctx = { sql, agent, client: clientOf(req, agent.agent_name), deps };

    // 本機大檔案上傳：PUT .../files/<folder>/<filename>?title=…&department=…
    const m = /\/files\/([a-z0-9][a-z0-9-]{0,39})\/([^/?#]+)$/.exec(new URL(req.url).pathname);
    if (m && req.method === "PUT") {
      try {
        if (!agent.scopes.includes("write") || agent.denied_tools.includes("upload_file")) throw new HttpError(403, "需要 write 權限");
        if (!deps.bunny) throw new HttpError(503, "Bunny 還沒設定");
        const q = new URL(req.url).searchParams;
        const filename = decodeURIComponent(m[2]);
        deps.bunny.check(m[1], filename);
        const bytes = await deps.bunny.readCapped(req.body);
        return json(200, await storeFile(c, m[1], filename, bytes, {
          title: q.get("title") || filename, department: q.get("department") || "general", summary: q.get("summary") || null }));
      } catch (e) {
        return e instanceof HttpError ? json(e.status, { error: e.message }) : json(500, { error: safeMessage(e) });
      }
    }

    if (req.method !== "POST") return json(405, { error: "MCP 請用 POST（這個伺服器不開 SSE 串流）" }, { Allow: "POST" });
    const body = await req.json().catch(() => undefined);
    if (body === undefined) return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON 格式錯誤" } });
    if (Array.isArray(body)) {
      if (body.length > 20) return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "一次最多 20 個請求" } });
      const out = (await Promise.all(body.filter(isObj).map((m) => rpc(m, c)))).filter(Boolean);
      return out.length ? json(200, out) : new Response(null, { status: 202, headers: CORS_HEADERS });
    }
    if (!isObj(body)) return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "請求格式錯誤" } });
    const res = await rpc(body, c);
    return res ? json(200, res) : new Response(null, { status: 202, headers: CORS_HEADERS });
  };
}

export const toolNames = TOOLS.map((t) => ({ name: t.name, scope: t.scope }));
