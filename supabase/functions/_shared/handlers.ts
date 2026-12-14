// social-send、social-sync、archive-worker 的請求處理（不含 Deno 專屬程式，測試可以直接用）
import { createSocial } from "./social.ts";
import type { Zernio } from "./zernio.ts";
import { runArchive, type ArchiveDeps } from "./archive.ts";
import { verifyUser } from "./auth.ts";
import { bearer, HttpError, isObj, json, safeMessage, sha256Hex, CORS_HEADERS } from "./util.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;

export interface SendDeps {
  sql: Sql; zernio: Zernio; supabaseUrl: string; anonKey: string; fetchFn?: typeof fetch; now?: () => Date;
  // 測試用：跳過 Supabase Auth，直接給 user
  userOverride?: { id: string; email: string | null; aal: string };
}

export function socialSendHandler(deps: SendDeps) {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    if (req.method !== "POST") return json(405, { error: "只接受 POST" });
    try {
      const user = deps.userOverride ?? await verifyUser(bearer(req), { supabaseUrl: deps.supabaseUrl, anonKey: deps.anonKey, fetchFn: deps.fetchFn });
      const [m] = await deps.sql`select role from public.dashboard_allowlist where user_id = ${user.id}`;
      if (m?.role !== "owner") throw new HttpError(403, "只有老闆（owner）能核准、退回、撤回、改期");
      // 對外發送等於動到社群帳號，跟管理後台一樣要完成兩步驟驗證
      if (user.aal !== "aal2") throw new HttpError(403, "請先完成兩步驟驗證（驗證器 App 的 6 位數）再核准");
      const body = await req.json().catch(() => null);
      if (!isObj(body) || typeof body.action !== "string") throw new HttpError(400, "缺少 action");
      const id = Number(body.id);
      const s = createSocial(deps.sql, deps.zernio, user.id, deps.now);
      const needId = () => { if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "缺少 id"); return id; };
      switch (body.action) {
        case "approve_draft":   return json(200, { ok: true, draft: await s.approveDraft(needId()), dry_run: deps.zernio.dryRun });
        case "reject_draft":    return json(200, { ok: true, draft: await s.rejectDraft(needId(), String(body.reason ?? "")) });
        case "withdraw_draft":  return json(200, { ok: true, draft: await s.withdraw(needId()) });
        case "reschedule_draft":return json(200, { ok: true, draft: await s.reschedule(needId(), String(body.when ?? "")) });
        case "approve_reply":   return json(200, { ok: true, reply: await s.approveReply(needId(), typeof body.text === "string" ? body.text : undefined), dry_run: deps.zernio.dryRun });
        case "reject_reply":    return json(200, { ok: true, reply: await s.rejectReply(needId()) });
        case "refresh_accounts": {
          const accounts = await deps.zernio.listAccounts();
          let skipped = 0;
          for (const a of accounts) {
            if (!a.platform) continue;
            if (!["facebook", "instagram", "threads", "x", "linkedin", "tiktok", "youtube"].includes(a.platform)) { skipped++; continue; }
            await deps.sql`insert into public.social_accounts (platform, account_name, zernio_account_id)
                           values (${a.platform}, ${a.name || a.id}, ${a.id})
                           on conflict (zernio_account_id) do update set account_name = excluded.account_name, platform = excluded.platform`;
          }
          return json(200, { ok: true, accounts: accounts.length - skipped, skipped });
        }
        default: throw new HttpError(400, "不認得的 action");
      }
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message, ...(e.detail ? { detail: e.detail } : {}) });
      return json(500, { error: "伺服器錯誤：" + safeMessage(e) });
    }
  };
}

// 排程呼叫（pg_cron → Edge Function）：比對 x-cron-secret 的指紋
export async function checkCron(sql: Sql, req: Request): Promise<boolean> {
  const got = req.headers.get("x-cron-secret") ?? "";
  if (!got) return false;
  const [row] = await sql`select value #>> '{}' as h from knowledge.settings where key = 'cron_secret_sha256'`;
  return !!row?.h && row.h === await sha256Hex(got);
}

export function socialSyncHandler(deps: { sql: Sql; zernio: Zernio; now?: () => Date }) {
  return async (req: Request): Promise<Response> => {
    if (!(await checkCron(deps.sql, req))) return json(401, { error: "只給排程呼叫" });
    const sql = deps.sql;
    const report: Record<string, unknown> = { dry_run: deps.zernio.dryRun };
    // 1. 已排程的貼文查狀態
    try {
      const rows = await sql`select id, zernio_post_id from public.drafts where status = 'scheduled' and zernio_post_id is not null
                              and scheduled_at < now() + interval '5 minutes' limit 50`;
      let published = 0, failed = 0;
      for (const r of rows) {
        const p = await deps.zernio.getPost(r.zernio_post_id);
        if (p.status === "published") {
          published += (await sql`update public.drafts set status = 'published', updated_at = now() where id = ${r.id} and status = 'scheduled'`).count;
        } else if (p.status === "failed" || p.status === "partial") {
          failed += (await sql`update public.drafts set status = 'failed', send_result = ${p.error ?? "Zernio 回報發布失敗"}, updated_at = now()
                                where id = ${r.id} and status = 'scheduled'`).count;
        }
      }
      report.posts = { checked: rows.length, published, failed };
    } catch (e) { report.posts_error = safeMessage(e); }
    // 2. 社群數據（同一天同帳號覆蓋）
    try {
      const day = new Date((deps.now?.() ?? new Date()).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
      const ms = await deps.zernio.metrics(day);
      for (const m of ms) {
        await sql`insert into public.platform_daily_metrics (day, platform, account, followers, reach, engagement, posts, source, updated_at)
                  values (${day}, ${m.platform}, ${m.account}, ${m.followers ?? null}, ${m.reach ?? null}, ${m.engagement ?? null}, ${m.posts ?? null}, 'zernio', now())
                  on conflict (day, platform, account) do update set followers = excluded.followers, reach = excluded.reach,
                    engagement = excluded.engagement, posts = excluded.posts, updated_at = now()`;
      }
      report.metrics = ms.length;
    } catch (e) { report.metrics_error = safeMessage(e); }
    // 3. 新留言、私訊 → 待審（不自動回）
    try {
      const items = await deps.zernio.inbox();
      let added = 0;
      for (const it of items) {
        added += (await sql`insert into public.reply_approvals (kind, platform, zernio_account_id, target_name, original_text, original_ref)
                            values (${it.kind}, ${it.platform}, ${it.accountId || null}, ${it.from || null}, ${it.text}, ${it.ref})
                            on conflict (platform, original_ref) do nothing`).count;
      }
      report.inbox = { seen: items.length, added };
    } catch (e) { report.inbox_error = safeMessage(e); }
    return json(200, report);
  };
}

export function archiveWorkerHandler(deps: { sql: Sql; archive: ArchiveDeps }) {
  return async (req: Request): Promise<Response> => {
    if (!(await checkCron(deps.sql, req))) return json(401, { error: "只給排程呼叫" });
    return json(200, await runArchive(deps.sql, deps.archive, { limit: 100 }));
  };
}
