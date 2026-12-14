-- 本機檢查：套完所有 migration 後跑。任何一項不符合就丟錯，psql 會以非 0 結束。
\set ON_ERROR_STOP on

-- 準備兩個帳號：老闆、員工、還有一個不在名單的
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'owner@example.com'),
  ('00000000-0000-0000-0000-00000000000b', 'staff@example.com'),
  ('00000000-0000-0000-0000-00000000000c', 'stranger@example.com');
insert into public.dashboard_allowlist (user_id, email, role) values
  ('00000000-0000-0000-0000-00000000000a', 'owner@example.com', 'owner'),
  ('00000000-0000-0000-0000-00000000000b', 'staff@example.com', 'staff');

-- 示範資料
insert into public.boss_pending (title, options, due_at) values ('下季廣告預算', '{加碼,維持}', now() + interval '2 days');
insert into public.social_accounts (platform, account_name, zernio_account_id) values ('instagram', 'demo.shop', 'acc_demo');
insert into public.drafts (platform, zernio_account_id, content, scheduled_at) values ('instagram', 'acc_demo', '示範貼文', now() + interval '1 day');
insert into public.reply_approvals (kind, platform, original_text, original_ref) values ('comment', 'instagram', '請問有分期嗎？', 'c_1');
insert into public.platform_daily_metrics (day, platform, account, followers) values (current_date, 'instagram', 'demo.shop', 100);
insert into public.ai_expenses (tool_name, amount) values ('Claude', 600);

-- 卡片寫入會自動切段、標記備份
insert into knowledge.entries (slug, kind, title, summary, content, department)
values ('sop:refund', 'sop', '退費流程', '七天內可退費', repeat('客人申請退費時，先確認訂單編號。', 80), 'service');
insert into knowledge.entries (slug, kind, title, content, department, sensitivity)
values ('note:secret-pay', 'note', '薪資表', '限閱內容', 'general', 'restricted');

do $$
declare n int; s jsonb;
begin
  select count(*) into n from knowledge.rag_chunks where source_key = 'sop:refund';
  if n < 2 then raise exception 'FAIL: 長卡片應該切成多段，實際 %', n; end if;
  select count(*) into n from knowledge.rag_chunks where source_key = 'note:secret-pay';
  if n <> 0 then raise exception 'FAIL: 限閱卡不能切段'; end if;
  select count(*) into n from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id
   where e.slug = 'sop:refund' and a.needs_drive;
  if n <> 1 then raise exception 'FAIL: 一般卡要標記備份到雲端硬碟'; end if;
  select count(*) into n from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id
   where e.slug = 'note:secret-pay' and a.needs_drive;
  if n <> 0 then raise exception 'FAIL: 限閱卡不能備份到雲端硬碟'; end if;
  -- 內容沒變的段落保留向量
  update knowledge.rag_chunks set embedding = array_fill(0.1::real, array[1536])::extensions.vector where source_key = 'sop:refund';
  update knowledge.entries set tags = '{退費}' where slug = 'sop:refund';
  select count(*) into n from knowledge.rag_chunks where source_key = 'sop:refund' and embedding is null;
  if n <> 0 then raise exception 'FAIL: 內容沒變卻把向量清掉了'; end if;
  update knowledge.entries set content = '全新內容' where slug = 'sop:refund';
  select count(*) into n from knowledge.rag_chunks where source_key = 'sop:refund';
  if n <> 1 then raise exception 'FAIL: 內容變短後舊段落沒刪，剩 %', n; end if;
  select count(*) into n from knowledge.rag_chunks where source_key = 'sop:refund' and embedding is null;
  if n <> 1 then raise exception 'FAIL: 內容變了要重算向量'; end if;
  -- 搜尋不回限閱卡
  select count(*) into n from knowledge.search('薪資');
  if n <> 0 then raise exception 'FAIL: 關鍵字搜尋回了限閱卡'; end if;
  select count(*) into n from knowledge.search('退費 流程');
  if n <> 1 then raise exception 'FAIL: 關鍵字搜尋找不到退費流程'; end if;
  -- 小鎮統計只有數字
  s := knowledge.town_stats();
  if s::text like '%退費%' then raise exception 'FAIL: town_stats 帶出了卡片標題'; end if;
  if (s->>'total_cards')::int <> 2 then raise exception 'FAIL: town_stats 卡片數 %', s->>'total_cards'; end if;
  -- 申請加入
  s := knowledge.request_access('grok-bot', repeat('a', 64), '查知識庫');
  if not (s->>'ok')::boolean then raise exception 'FAIL: 申請失敗 %', s; end if;
  s := knowledge.request_access('grok-bot', repeat('a', 64), '再申請一次');
  if (s->>'ok')::boolean then raise exception 'FAIL: 同一個指紋不能申請兩次'; end if;
  s := knowledge.request_access('BAD NAME', repeat('b', 64), 'x');
  if (s->>'ok')::boolean then raise exception 'FAIL: 名稱格式不對要擋'; end if;
  -- 通行碼查詢
  insert into knowledge.agent_tokens (agent_name, token_sha256, scopes) values ('小鎮看板', repeat('c', 64), '{read}');
  select count(*) into n from knowledge.kb_agent_auth(repeat('c', 64));
  if n <> 1 then raise exception 'FAIL: kb_agent_auth 查不到啟用中的通行碼'; end if;
  update knowledge.agent_tokens set enabled = false where token_sha256 = repeat('c', 64);
  select count(*) into n from knowledge.kb_agent_auth(repeat('c', 64));
  if n <> 0 then raise exception 'FAIL: 停用的通行碼還能用'; end if;
  -- 排程設定
  s := knowledge.setup_schedules('https://abcdefghijklmnop.supabase.co');
  select count(*) into n from cron.job where jobname in ('town-social-sync','town-archive-worker');
  if n <> 2 then raise exception 'FAIL: 排程沒建好'; end if;
  if exists (select 1 from cron.job where command ~ '[0-9a-f]{64}') then raise exception 'FAIL: 排程指令裡出現密碼原文'; end if;
  raise notice 'OK: 知識庫、向量、備份標記、申請、通行碼、排程';
end $$;

-- 以下用不同身分檢查 RLS
-- 知識圖譜：固定關聯種類、兩端要存在、不能自己連自己、限閱卡不出現、關聯變了要重新備份
insert into knowledge.entries (slug, kind, title, department) values
  ('project:customer-care', 'project', '客服專案', 'service'),
  ('person:amy', 'person', 'Amy（客服主管）', 'service'),
  ('note:lonely', 'note', '還沒連任何東西的卡', 'general');
update knowledge.archive_state set needs_drive = false;
do $$
declare n int; g jsonb;
begin
  insert into knowledge.relations (from_slug, to_slug, rel_type, created_by) values
    ('sop:refund', 'project:customer-care', 'part_of', 'test'),
    ('project:customer-care', 'person:amy', 'made_by', 'test'),
    ('note:secret-pay', 'project:customer-care', 'related_to', 'test');
  begin
    insert into knowledge.relations (from_slug, to_slug, rel_type) values ('sop:refund', 'person:amy', 'relates_to');
    raise exception 'FAIL: 不在清單的關聯種類也能寫';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into knowledge.relations (from_slug, to_slug, rel_type) values ('sop:refund', 'sop:nope', 'uses');
    raise exception 'FAIL: 連到不存在的卡也能寫';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into knowledge.relations (from_slug, to_slug, rel_type) values ('sop:refund', 'sop:refund', 'uses');
    raise exception 'FAIL: 卡片能連到自己';
  exception when check_violation then null;
  end;
  select count(*) into n from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id
   where a.needs_drive and e.slug in ('sop:refund', 'project:customer-care', 'person:amy');
  if n <> 3 then raise exception 'FAIL: 關聯變了，兩端的卡要重新備份（實際 %）', n; end if;
  select count(*) into n from knowledge.archive_state a join knowledge.entries e on e.id = a.entry_id
   where a.needs_drive and e.slug = 'note:secret-pay';
  if n <> 0 then raise exception 'FAIL: 限閱卡因為關聯被排進備份'; end if;
  g := knowledge.graph_neighbors('sop:refund', 2);
  if jsonb_array_length(g->'nodes') <> 3 or jsonb_array_length(g->'edges') <> 2 then raise exception 'FAIL: 兩層圖譜不對 %', g; end if;
  if g::text like '%secret-pay%' then raise exception 'FAIL: 圖譜帶出了限閱卡'; end if;
  if knowledge.graph_neighbors('note:secret-pay', 1) is not null then raise exception 'FAIL: 限閱卡也能查圖譜'; end if;
  g := knowledge.graph_health();
  if not (g->'orphans') ? 'note:lonely' then raise exception 'FAIL: 孤兒卡沒列出來 %', g; end if;
  g := knowledge.graph_export('', 2);
  if jsonb_array_length(g->'cards') <> 2 or (g->>'done')::boolean then raise exception 'FAIL: 匯出分頁不對'; end if;
  g := knowledge.graph_export(g->>'next_after', 500);
  if not (g->>'done')::boolean or g::text like '%薪資%' then raise exception 'FAIL: 匯出第二頁不對或帶出限閱卡'; end if;
  delete from knowledge.entries where slug = 'person:amy';
  select count(*) into n from knowledge.relations where to_slug = 'person:amy';
  if n <> 0 then raise exception 'FAIL: 刪卡後關聯沒一起刪'; end if;
  -- 回報欄位
  insert into knowledge.task_log (agent, client, task, result, assigned_by, status, not_done)
  values ('grok-bot', 'Grok Bot', '整理退費 SOP', '已更新 sop:refund', '老闆', 'partial', '英文版還沒寫');
  begin
    insert into knowledge.task_log (agent, task, status) values ('x', 'y', 'whatever');
    raise exception 'FAIL: 回報狀態可以亂填';
  exception when check_violation then null;
  end;
  raise notice 'OK: 知識圖譜、回報';
end $$;

create or replace function pg_temp.as_user(p_uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_uid, false);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, false);
end $$;

-- 員工
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
set role authenticated;
do $$
declare n int;
begin
  select count(*) into n from public.drafts;           if n <> 1 then raise exception 'FAIL: 員工要看得到發文月曆'; end if;
  select count(*) into n from public.platform_daily_metrics; if n <> 1 then raise exception 'FAIL: 員工要看得到社群數據'; end if;
  select count(*) into n from public.boss_pending;     if n <> 0 then raise exception 'FAIL: 員工看得到老闆待辦'; end if;
  select count(*) into n from public.ai_expenses;      if n <> 0 then raise exception 'FAIL: 員工看得到 AI 支出'; end if;
  select count(*) into n from public.reply_approvals;  if n <> 0 then raise exception 'FAIL: 員工看得到審批中心'; end if;
  update public.drafts set content = '員工偷改' where true;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL: 員工可以改草稿'; end if;
  begin
    update public.drafts set status = 'scheduled';
    raise exception 'FAIL: 員工可以直接改狀態';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.decide_pending(1, '加碼');
    raise exception 'FAIL: 員工可以決定老闆待辦';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from knowledge.entries;
    raise exception 'FAIL: 登入的帳號讀得到 knowledge schema';
  exception when insufficient_privilege then null;
  end;
  insert into public.drafts (platform, content) values ('threads', '員工新增的草稿');
  begin
    insert into public.drafts (platform, content, status) values ('threads', '想直接排程', 'scheduled');
    raise exception 'FAIL: 員工新增時可以直接設成已排程';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from public.town_reports(5);
    raise exception 'FAIL: 員工看得到回報牆';
  exception when insufficient_privilege then null;
  end;
  raise notice 'OK: 員工權限';
end $$;
reset role;

-- 老闆
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
set role authenticated;
do $$
declare n int; r jsonb;
begin
  select count(*) into n from public.boss_pending;     if n <> 1 then raise exception 'FAIL: 老闆看不到待辦'; end if;
  select count(*) into n from public.reply_approvals;  if n <> 1 then raise exception 'FAIL: 老闆看不到審批'; end if;
  update public.reply_approvals set ai_reply = '有的，可以分 3 期' where original_ref = 'c_1';
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: 老闆改不了擬回覆'; end if;
  begin
    update public.reply_approvals set status = 'sent';
    raise exception 'FAIL: 瀏覽器可以直接把回覆改成已送出';
  exception when insufficient_privilege then null;
  end;
  update public.drafts set content = '老闆改內文' where status = 'draft' and content = '示範貼文';
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: 老闆改不了草稿內文'; end if;
  perform public.decide_pending(1, '加碼');
  select count(*) into n from public.boss_pending where status = 'decided' and decision = '加碼';
  if n <> 1 then raise exception 'FAIL: 老闆決定沒寫進去'; end if;
  begin
    perform public.decide_pending(1, '維持');
    raise exception 'FAIL: 已決定的還能再決定';
  exception when no_data_found then null;
  end;
  select count(*) into n from public.town_reports(10) where status = 'partial' and not_done is not null;
  if n <> 1 then raise exception 'FAIL: 老闆看不到回報牆'; end if;
  r := public.town_me();
  if r->>'role' <> 'owner' or (r->>'pending_replies')::int <> 1 then raise exception 'FAIL: town_me %', r; end if;
  raise notice 'OK: 老闆權限';
end $$;
reset role;

-- 不在名單的帳號
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
set role authenticated;
do $$
declare n int;
begin
  select count(*) into n from public.drafts; if n <> 0 then raise exception 'FAIL: 不在名單的帳號看得到月曆'; end if;
  select count(*) into n from public.dashboard_allowlist; if n <> 0 then raise exception 'FAIL: 不在名單的帳號看得到名單'; end if;
  if public.town_me()->>'role' is not null then raise exception 'FAIL: 不在名單卻有角色'; end if;
  raise notice 'OK: 不在名單的帳號';
end $$;
reset role;

-- 沒登入
set role anon;
do $$
begin
  begin
    perform count(*) from public.drafts;
    raise exception 'FAIL: 沒登入讀得到發文月曆';
  exception when insufficient_privilege then null;
  end;
  raise notice 'OK: 沒登入';
end $$;
reset role;
