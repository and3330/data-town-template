-- 02 中央知識庫核心：知識卡、任務紀錄、通行碼
-- knowledge schema 不對外開放（瀏覽器碰不到），只有 Edge Function 用資料庫連線讀寫。
create schema if not exists knowledge;
revoke all on schema knowledge from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema knowledge from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema knowledge from authenticated'; end if;
end $$;

-- 部門（小鎮上每個部門一棟樓）
create table if not exists knowledge.departments (
  code        text primary key check (code ~ '^[a-z][a-z0-9-]{0,30}$'),
  name_zh     text not null,
  sort        int  not null default 100,
  created_at  timestamptz not null default now()
);
insert into knowledge.departments (code, name_zh, sort) values
  ('general',   '總務', 90),
  ('marketing', '行銷', 10),
  ('course',    '課程', 20),
  ('service',   '客服', 30)
on conflict (code) do nothing;

-- 產生搜尋欄位用（array_to_string 不是 immutable，包一層）
create or replace function knowledge.tags_text(text[]) returns text
language sql immutable parallel safe set search_path = '' as $$ select coalesce(array_to_string($1, ' '), '') $$;

-- 知識卡
create table if not exists knowledge.entries (
  id           uuid primary key default gen_random_uuid(),
  slug         text not null unique check (slug ~ '^[a-z]{2,20}:[a-z0-9][a-z0-9._-]{0,120}$'),
  kind         text not null default 'note' check (kind ~ '^[a-z]{2,20}$'),
  title        text not null check (length(title) between 1 and 300),
  summary      text,
  content      text,
  department   text not null default 'general' references knowledge.departments(code) on update cascade,
  project      text,
  tags         text[] not null default '{}',
  source_url   text,
  sensitivity  text not null default 'normal' check (sensitivity in ('normal','restricted')),
  status       text not null default 'active' check (status in ('active','draft','outdated')),
  created_by   text,
  updated_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  search_text  text generated always as (
    coalesce(title,'') || ' ' || coalesce(summary,'') || ' ' || coalesce(content,'') || ' ' || knowledge.tags_text(tags)
  ) stored
);
create index if not exists entries_department_idx on knowledge.entries (department);
create index if not exists entries_updated_idx on knowledge.entries (updated_at desc);
create index if not exists entries_search_trgm on knowledge.entries using gin (search_text extensions.gin_trgm_ops);

create or replace function knowledge.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists entries_touch on knowledge.entries;
create trigger entries_touch before update on knowledge.entries
  for each row execute function knowledge.touch_updated_at();

-- 任務紀錄：每次 AI 寫入都記一筆，client 記是哪種客戶端（Claude Code、Grok Bot…）
create table if not exists knowledge.task_log (
  id           bigint generated always as identity primary key,
  agent        text not null,
  client       text,
  task         text not null,
  findings     text,
  result       text,
  entry_slugs  text[] not null default '{}',
  created_at   timestamptz not null default now()
);
create index if not exists task_log_created_idx on knowledge.task_log (created_at desc);

-- 通行碼：只存 sha256 指紋，不存原文
create table if not exists knowledge.agent_tokens (
  id            bigint generated always as identity primary key,
  agent_name    text not null check (length(btrim(agent_name)) between 1 and 40),
  token_sha256  text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  role          text not null default 'agent' check (role in ('owner','agent','viewer')),
  scopes        text[] not null default '{read}' check (scopes <@ array['read','write','admin']),
  denied_tools  text[] not null default '{}',
  connectors    text[] not null default '{}',
  enabled       boolean not null default true,
  note          text,
  created_at    timestamptz not null default now(),
  disabled_at   timestamptz,
  last_used_at  timestamptz
);

-- 用指紋查通行碼；查得到就順便記最後使用時間
create or replace function knowledge.kb_agent_auth(p_sha256 text)
returns table (id bigint, agent_name text, role text, scopes text[], denied_tools text[], connectors text[])
language plpgsql security definer set search_path = '' as $$
begin
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then return; end if;
  return query
    update knowledge.agent_tokens t set last_used_at = now()
     where t.token_sha256 = p_sha256 and t.enabled
    returning t.id, t.agent_name, t.role, t.scopes, t.denied_tools, t.connectors;
end $$;
revoke all on function knowledge.kb_agent_auth(text) from public;

-- 關鍵字搜尋：每個詞都要出現（中文用子字串比對）
create or replace function knowledge.search(q text, p_kind text default null, p_department text default null, max_results int default 10)
returns table (slug text, kind text, title text, summary text, department text, status text, updated_at timestamptz)
language sql stable set search_path = '' as $$
  select e.slug, e.kind, e.title, e.summary, e.department, e.status, e.updated_at
    from knowledge.entries e
   where e.sensitivity = 'normal'
     and (p_kind is null or e.kind = p_kind)
     and (p_department is null or e.department = p_department)
     and not exists (
       select 1 from unnest(regexp_split_to_array(btrim(coalesce(q,'')), '\s+')) w
        where w <> '' and e.search_text not ilike '%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'
     )
   order by (e.status = 'outdated'), e.updated_at desc
   limit least(greatest(coalesce(max_results, 10), 1), 50);
$$;

-- 小鎮統計：只回數字，不回標題或內容
create or replace function knowledge.town_stats()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'generated_at', now(),
    'departments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', d.code, 'name', d.name_zh,
               'cards', (select count(*) from knowledge.entries e where e.department = d.code and e.status <> 'outdated'),
               'busy_7d', (select count(*) from knowledge.entries e where e.department = d.code and e.updated_at > now() - interval '7 days')
                        + (select count(*) from knowledge.task_log t where t.created_at > now() - interval '7 days'
                             and exists (select 1 from knowledge.entries e where e.slug = any(t.entry_slugs) and e.department = d.code))
             ) order by d.sort, d.code)
        from knowledge.departments d), '[]'::jsonb),
    'total_cards', (select count(*) from knowledge.entries where status <> 'outdated'),
    'tasks_7d', (select count(*) from knowledge.task_log where created_at > now() - interval '7 days')
  );
$$;
revoke all on function knowledge.town_stats() from public;

alter table knowledge.departments  enable row level security;
alter table knowledge.entries      enable row level security;
alter table knowledge.task_log     enable row level security;
alter table knowledge.agent_tokens enable row level security;
