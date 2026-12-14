-- 04 小鎮的各棟大樓：登入名單、老闆待辦、社群帳號、發文月曆、回覆審批、社群數據、AI 支出
-- 這些表在 public，瀏覽器用登入後的身分讀，全部靠 RLS 擋。
-- 狀態改變（核准、退回、撤回、改期、送出回覆）一律走 Edge Function social-send，瀏覽器不能直接改狀態。

-- 登入名單：owner（老闆）／staff（員工）
create table if not exists public.dashboard_allowlist (
  user_id    uuid primary key,
  email      text,
  role       text not null check (role in ('owner','staff')),
  created_at timestamptz not null default now()
);

create or replace function public.town_role() returns text
language sql stable security definer set search_path = '' as $$
  select a.role from public.dashboard_allowlist a where a.user_id = auth.uid();
$$;
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select a.role = 'owner' from public.dashboard_allowlist a where a.user_id = auth.uid()), false);
$$;
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.dashboard_allowlist a where a.user_id = auth.uid());
$$;

-- 老闆待辦
create table if not exists public.boss_pending (
  id           bigint generated always as identity primary key,
  title        text not null,
  description  text,
  options      text[] not null default '{}',
  due_at       timestamptz,
  status       text not null default 'pending' check (status in ('pending','decided','cancelled')),
  decision     text,
  decided_at   timestamptz,
  proposed_by  text,
  created_at   timestamptz not null default now()
);

-- 社群帳號（從 Zernio 帳號清單填）
create table if not exists public.social_accounts (
  id                 bigint generated always as identity primary key,
  platform           text not null check (platform in ('facebook','instagram','threads','x','linkedin','tiktok','youtube')),
  account_name       text not null,
  zernio_account_id  text unique,
  created_at         timestamptz not null default now()
);

-- 發文草稿與排程
create table if not exists public.drafts (
  id                 bigint generated always as identity primary key,
  platform           text not null check (platform in ('facebook','instagram','threads','x','linkedin','tiktok','youtube')),
  zernio_account_id  text,
  content            text not null default '',
  image_url          text check (image_url is null or image_url ~ '^https://'),
  scheduled_at       timestamptz,
  status             text not null default 'draft'
                     check (status in ('draft','scheduling','scheduled','published','failed','rejected','cancelled','superseded')),
  reject_reason      text,
  zernio_post_id     text,
  send_result        text,
  retry_count        int not null default 0,
  revision           int not null default 1,
  parent_id          bigint references public.drafts(id),
  created_by         text,
  approved_by        uuid,
  approved_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists drafts_scheduled_idx on public.drafts (scheduled_at);
create index if not exists drafts_status_idx on public.drafts (status);

-- 社群回覆審批
create table if not exists public.reply_approvals (
  id                 bigint generated always as identity primary key,
  kind               text not null check (kind in ('comment','dm')),
  platform           text not null,
  zernio_account_id  text,
  target_name        text,
  original_text      text not null,
  original_ref       text not null,
  ai_reply           text,
  status             text not null default 'pending' check (status in ('pending','approved','sent','failed','rejected')),
  idempotency_key    text not null unique default gen_random_uuid()::text,
  send_result        text,
  handled_by         uuid,
  handled_at         timestamptz,
  created_at         timestamptz not null default now(),
  unique (platform, original_ref)
);

-- 社群數據（每天每個帳號一筆）
create table if not exists public.platform_daily_metrics (
  day          date not null,
  platform     text not null,
  account      text not null,
  followers    bigint,
  reach        bigint,
  engagement   bigint,
  posts        int,
  source       text not null default 'zernio',
  updated_at   timestamptz not null default now(),
  primary key (day, platform, account)
);

-- AI 支出
create table if not exists public.ai_expenses (
  id         bigint generated always as identity primary key,
  day        date not null default current_date,
  tool_name  text not null,
  amount     numeric(12,2) not null check (amount >= 0),
  currency   text not null default 'TWD' check (currency ~ '^[A-Z]{3}$'),
  purpose    text,
  created_at timestamptz not null default now()
);

-- 操作紀錄（誰在小鎮按了什麼）
create table if not exists public.town_actions (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    uuid,
  action     text not null,
  target     text,
  detail     jsonb not null default '{}'
);

-- RLS
alter table public.dashboard_allowlist    enable row level security;
alter table public.boss_pending           enable row level security;
alter table public.social_accounts        enable row level security;
alter table public.drafts                 enable row level security;
alter table public.reply_approvals        enable row level security;
alter table public.platform_daily_metrics enable row level security;
alter table public.ai_expenses            enable row level security;
alter table public.town_actions           enable row level security;

do $$
declare t text;
begin
  foreach t in array array['dashboard_allowlist','boss_pending','social_accounts','drafts','reply_approvals',
                           'platform_daily_metrics','ai_expenses','town_actions'] loop
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on public.%I from anon', t);
    end if;
  end loop;
end $$;

-- 自己看得到自己在不在名單；owner 看得到全部
drop policy if exists allowlist_read on public.dashboard_allowlist;
create policy allowlist_read on public.dashboard_allowlist for select to authenticated
  using (user_id = auth.uid() or public.is_owner());

-- 老闆待辦：只有 owner
drop policy if exists boss_owner_read on public.boss_pending;
create policy boss_owner_read on public.boss_pending for select to authenticated using (public.is_owner());

-- 社群帳號、發文月曆、社群數據：owner＋staff 看得到
drop policy if exists social_accounts_read on public.social_accounts;
create policy social_accounts_read on public.social_accounts for select to authenticated using (public.is_member());
drop policy if exists drafts_read on public.drafts;
create policy drafts_read on public.drafts for select to authenticated using (public.is_member());
drop policy if exists metrics_read on public.platform_daily_metrics;
create policy metrics_read on public.platform_daily_metrics for select to authenticated using (public.is_member());

-- 草稿：owner 和 staff 都能新增「草稿」；改內文或時間只有 owner，而且只限還沒排程的
drop policy if exists drafts_insert on public.drafts;
create policy drafts_insert on public.drafts for insert to authenticated
  with check (public.is_member() and status = 'draft' and zernio_post_id is null and approved_by is null);
drop policy if exists drafts_edit on public.drafts;
create policy drafts_edit on public.drafts for update to authenticated
  using (public.is_owner() and status in ('draft','failed','rejected'))
  with check (public.is_owner() and status in ('draft','failed','rejected') and zernio_post_id is null);

-- 回覆審批：只有 owner；只能改「擬回覆」文字，狀態交給 social-send
drop policy if exists replies_owner_read on public.reply_approvals;
create policy replies_owner_read on public.reply_approvals for select to authenticated using (public.is_owner());

-- AI 支出：只有 owner
drop policy if exists expenses_owner_read on public.ai_expenses;
create policy expenses_owner_read on public.ai_expenses for select to authenticated using (public.is_owner());
drop policy if exists expenses_owner_insert on public.ai_expenses;
create policy expenses_owner_insert on public.ai_expenses for insert to authenticated with check (public.is_owner());

drop policy if exists actions_owner_read on public.town_actions;
create policy actions_owner_read on public.town_actions for select to authenticated using (public.is_owner());

-- 欄位層級：草稿只能改這幾欄；回覆只能改擬回覆
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke update on public.drafts from authenticated;
    grant update (content, image_url, platform, zernio_account_id, scheduled_at) on public.drafts to authenticated;
    revoke update on public.reply_approvals from authenticated;
    grant update (ai_reply) on public.reply_approvals to authenticated;
    revoke insert, update, delete on public.dashboard_allowlist, public.boss_pending, public.social_accounts,
      public.platform_daily_metrics, public.town_actions from authenticated;
    revoke delete on public.drafts, public.reply_approvals, public.ai_expenses from authenticated;
    grant select on public.dashboard_allowlist, public.boss_pending, public.social_accounts, public.drafts,
      public.reply_approvals, public.platform_daily_metrics, public.ai_expenses, public.town_actions to authenticated;
    grant insert on public.drafts, public.ai_expenses to authenticated;
  end if;
end $$;

drop policy if exists replies_owner_edit on public.reply_approvals;
create policy replies_owner_edit on public.reply_approvals for update to authenticated
  using (public.is_owner() and status in ('pending','failed'))
  with check (public.is_owner() and status in ('pending','failed'));

-- 老闆按「決定」或「取消」：過期也不會自動決定
create or replace function public.decide_pending(p_id bigint, p_choice text, p_cancel boolean default false)
returns public.boss_pending language plpgsql security definer set search_path = '' as $$
declare r public.boss_pending;
begin
  if not public.is_owner() then raise exception '只有老闆能決定' using errcode = '42501'; end if;
  update public.boss_pending
     set status = case when p_cancel then 'cancelled' else 'decided' end,
         decision = case when p_cancel then null else p_choice end,
         decided_at = now()
   where id = p_id and status = 'pending'
     and (p_cancel or p_choice = any(options) or cardinality(options) = 0)
  returning * into r;
  if r.id is null then raise exception '找不到這筆待辦，或它已經處理過，或選項不在清單裡' using errcode = 'P0002'; end if;
  insert into public.town_actions (user_id, action, target, detail)
  values (auth.uid(), case when p_cancel then 'pending.cancel' else 'pending.decide' end, p_id::text, jsonb_build_object('choice', p_choice));
  return r;
end $$;
revoke all on function public.decide_pending(bigint, text, boolean) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.decide_pending(bigint, text, boolean) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.decide_pending(bigint, text, boolean) to authenticated;
  end if;
end $$;

-- 小鎮右上角用：我的角色、待審批數
create or replace function public.town_me()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'role', public.town_role(),
    'pending_replies', case when public.is_owner() then (select count(*) from public.reply_approvals where status = 'pending') else null end,
    'pending_decisions', case when public.is_owner() then (select count(*) from public.boss_pending where status = 'pending') else null end,
    'drafts_waiting', case when public.is_member() then (select count(*) from public.drafts where status in ('draft','failed')) else null end
  );
$$;
