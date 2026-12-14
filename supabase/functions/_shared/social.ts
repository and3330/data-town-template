// 發文與回覆的審批規則。social-send 呼叫這裡；測試（tests/social.test.ts）也直接測這裡。
// 原則：沒有老闆在小鎮按「核准」，什麼都不會送到 Zernio。
import type { Zernio } from "./zernio.ts";
import { HttpError, safeMessage } from "./util.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;

export const CHAR_LIMITS: Record<string, number> = {
  x: 280, threads: 500, instagram: 2200, facebook: 5000, linkedin: 3000, tiktok: 2200, youtube: 5000,
};
export const MIN_LEAD_MINUTES = 15;   // 預定時間至少比現在晚 15 分鐘
export const WITHDRAW_MINUTES = 10;   // 離發布超過 10 分鐘才能撤回

export interface DraftRow {
  id: number; platform: string; zernio_account_id: string | null; content: string; image_url: string | null;
  scheduled_at: Date | null; status: string; revision: number; retry_count: number; zernio_post_id: string | null;
}

export function checkDraft(d: DraftRow, now: Date, boundAccounts: Set<string>): string[] {
  const errors: string[] = [];
  const text = (d.content ?? "").trim();
  if (!d.scheduled_at) errors.push("還沒設定預定時間");
  else if (new Date(d.scheduled_at).getTime() < now.getTime() + MIN_LEAD_MINUTES * 60_000) {
    errors.push(`預定時間至少要比現在晚 ${MIN_LEAD_MINUTES} 分鐘（Zernio 收到過去或太近的時間會立刻發布）`);
  }
  if (!text) errors.push("內文是空的");
  if (text.includes("待補")) errors.push("內文還有「待補」");
  if (d.platform === "instagram" && !d.image_url) errors.push("IG 一定要附圖");
  const limit = CHAR_LIMITS[d.platform];
  const len = Array.from(text).length;
  if (limit && len > limit) errors.push(`${d.platform} 字數上限 ${limit}，現在 ${len} 字`);
  if (!d.zernio_account_id || !boundAccounts.has(d.zernio_account_id)) errors.push("這個帳號還沒綁 Zernio");
  return errors;
}

export const draftIdempotencyKey = (d: Pick<DraftRow, "id" | "revision" | "retry_count">) =>
  `draft-${d.id}-r${d.revision}-t${d.retry_count}`;

export const canWithdraw = (scheduledAt: Date, now: Date) =>
  new Date(scheduledAt).getTime() - now.getTime() > WITHDRAW_MINUTES * 60_000;

export function createSocial(sql: Sql, zernio: Zernio, actor: string, nowFn: () => Date = () => new Date()) {
  const log = (action: string, target: string, detail: Record<string, unknown> = {}) =>
    sql`insert into public.town_actions (user_id, action, target, detail) values (${actor}, ${action}, ${target}, ${sql.json(detail)})`;

  async function boundAccounts(): Promise<Set<string>> {
    const rows = await sql`select zernio_account_id from public.social_accounts where zernio_account_id is not null`;
    return new Set(rows.map((r: { zernio_account_id: string }) => r.zernio_account_id));
  }

  // 核准排程：draft／failed → scheduling（條件式更新，連按兩次第二次拿到 409）→ 檢查 → Zernio → scheduled／failed
  async function approveDraft(id: number) {
    const [d] = await sql`
      with prev as (select id, status from public.drafts where id = ${id} for update)
      update public.drafts x set status = 'scheduling', updated_at = now()
        from prev where x.id = prev.id and prev.status in ('draft','failed')
      returning x.*, prev.status as prev_status`;
    if (!d) throw new HttpError(409, "這篇已經在處理中，或不是可以核准的狀態");
    const errors = checkDraft(d, nowFn(), await boundAccounts());
    if (errors.length) {
      await sql`update public.drafts set status = ${d.prev_status}, updated_at = now() where id = ${id} and status = 'scheduling'`;
      throw new HttpError(422, errors.join("；"), { errors });
    }
    try {
      const r = await zernio.createPost({
        platform: d.platform, accountId: d.zernio_account_id, content: d.content, imageUrl: d.image_url, scheduledAt: new Date(d.scheduled_at),
      }, draftIdempotencyKey(d));
      const note = zernio.dryRun ? "試跑：沒有真的送到 Zernio" : "已送到 Zernio 排程";
      const [row] = await sql`update public.drafts set status = 'scheduled', zernio_post_id = ${r.id}, send_result = ${note},
                                approved_by = ${actor}, approved_at = now(), updated_at = now()
                              where id = ${id} returning *`;
      await log("draft.approve", String(id), { zernio_post_id: r.id, dry_run: zernio.dryRun });
      return row;
    } catch (e) {
      const msg = safeMessage(e);
      await sql`update public.drafts set status = 'failed', retry_count = retry_count + 1, send_result = ${msg}, updated_at = now() where id = ${id}`;
      await log("draft.approve_failed", String(id), { error: msg });
      throw new HttpError(502, `送到 Zernio 失敗：${msg}。修好之後可以再按一次核准重試。`);
    }
  }

  async function rejectDraft(id: number, reason: string) {
    if (!reason || !reason.trim()) throw new HttpError(400, "退回一定要寫原因");
    const [row] = await sql`update public.drafts set status = 'rejected', reject_reason = ${reason.trim()}, updated_at = now()
                            where id = ${id} and status in ('draft','failed') returning *`;
    if (!row) throw new HttpError(409, "只有草稿或失敗的貼文可以退回");
    await log("draft.reject", String(id), { reason: reason.trim() });
    return row;
  }

  // 撤回：scheduled → scheduling（鎖住）→ Zernio 刪除排程 → cancelled；失敗就退回 scheduled
  async function withdraw(id: number, finalStatus: "cancelled" | "superseded" = "cancelled") {
    const [d] = await sql`select * from public.drafts where id = ${id}`;
    if (!d || d.status !== "scheduled") throw new HttpError(409, "只有「已排程」的貼文可以撤回");
    if (!canWithdraw(d.scheduled_at, nowFn())) throw new HttpError(422, `離發布不到 ${WITHDRAW_MINUTES} 分鐘，已經不能撤回`);
    const [locked] = await sql`update public.drafts set status = 'scheduling', updated_at = now()
                               where id = ${id} and status = 'scheduled' returning id`;
    if (!locked) throw new HttpError(409, "這篇正在被處理，請重新整理再試");
    try {
      if (d.zernio_post_id) await zernio.deletePost(d.zernio_post_id);
    } catch (e) {
      const msg = safeMessage(e);
      await sql`update public.drafts set status = 'scheduled', send_result = ${"撤回失敗：" + msg}, updated_at = now() where id = ${id}`;
      throw new HttpError(502, `撤回失敗：${msg}`);
    }
    const [row] = await sql`update public.drafts set status = ${finalStatus}, updated_at = now() where id = ${id} returning *`;
    await log(finalStatus === "cancelled" ? "draft.withdraw" : "draft.supersede", String(id));
    return row;
  }

  // 改期：還沒排程的直接改；已排程的先撤回、舊的標 superseded、再新增 revision+1 的草稿等重新核准
  async function reschedule(id: number, when: string) {
    const t = new Date(when);
    if (Number.isNaN(t.getTime())) throw new HttpError(400, "新的時間格式不對");
    if (t.getTime() < nowFn().getTime() + MIN_LEAD_MINUTES * 60_000) throw new HttpError(422, `新的時間至少要比現在晚 ${MIN_LEAD_MINUTES} 分鐘`);
    const [d] = await sql`select * from public.drafts where id = ${id}`;
    if (!d) throw new HttpError(404, "找不到這篇");
    if (["draft", "failed", "rejected"].includes(d.status)) {
      const [row] = await sql`update public.drafts set scheduled_at = ${t}, updated_at = now()
                              where id = ${id} and status in ('draft','failed','rejected') returning *`;
      if (!row) throw new HttpError(409, "狀態剛剛變了，請重新整理");
      await log("draft.reschedule", String(id), { to: t.toISOString() });
      return row;
    }
    if (d.status !== "scheduled") throw new HttpError(409, "這個狀態不能改期");
    await withdraw(id, "superseded");
    const [row] = await sql`insert into public.drafts (platform, zernio_account_id, content, image_url, scheduled_at, status, revision, parent_id, created_by)
                            values (${d.platform}, ${d.zernio_account_id}, ${d.content}, ${d.image_url}, ${t}, 'draft', ${d.revision + 1}, ${id}, ${"改期自 #" + id})
                            returning *`;
    await log("draft.reschedule", String(id), { new_id: row.id, to: t.toISOString() });
    return row;
  }

  // 回覆核准：pending／failed → approved → Zernio → sent／failed
  async function approveReply(id: number, editedText?: string) {
    const [r] = await sql`
      with prev as (select id, status from public.reply_approvals where id = ${id} for update)
      update public.reply_approvals x set status = 'approved',
             ai_reply = coalesce(${editedText?.trim() || null}, x.ai_reply), handled_by = ${actor}, handled_at = now()
        from prev where x.id = prev.id and prev.status in ('pending','failed')
      returning x.*, prev.status as prev_status`;
    if (!r) throw new HttpError(409, "這則已經處理過，或正在處理中");
    if (!r.ai_reply || !String(r.ai_reply).trim()) {
      await sql`update public.reply_approvals set status = ${r.prev_status} where id = ${id}`;
      throw new HttpError(422, "回覆內容是空的，先寫好擬回覆再核准");
    }
    try {
      const out = await zernio.reply({ kind: r.kind, platform: r.platform, accountId: r.zernio_account_id, ref: r.original_ref, text: r.ai_reply }, r.idempotency_key);
      const note = zernio.dryRun ? `試跑：沒有真的送出（${out.id}）` : `已送出（${out.id}）`;
      const [row] = await sql`update public.reply_approvals set status = 'sent', send_result = ${note} where id = ${id} returning *`;
      await log("reply.approve", String(id), { dry_run: zernio.dryRun });
      return row;
    } catch (e) {
      const msg = safeMessage(e);
      await sql`update public.reply_approvals set status = 'failed', send_result = ${msg} where id = ${id}`;
      throw new HttpError(502, `回覆送出失敗：${msg}`);
    }
  }

  async function rejectReply(id: number) {
    const [row] = await sql`update public.reply_approvals set status = 'rejected', handled_by = ${actor}, handled_at = now()
                            where id = ${id} and status in ('pending','failed') returning *`;
    if (!row) throw new HttpError(409, "這則已經處理過");
    await log("reply.reject", String(id));
    return row;
  }

  return { approveDraft, rejectDraft, withdraw, reschedule, approveReply, rejectReply };
}
