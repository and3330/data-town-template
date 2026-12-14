-- 知識圖譜＋回報
--   知識圖譜：卡片是節點，knowledge.relations 是卡片之間的關聯（邊）。
--     關聯種類只能用 knowledge.relation_types 裡的固定幾種，避免同一個意思出現 related／related_to／relates_to 好幾種寫法。
--     人、專案、工具、主題、客戶這類「實體」也各自是一張卡（person: project: tool: topic: org:），其他卡用關聯連過去。
--   回報：Claude Code、Grok Bot 每次寫入都留一筆 knowledge.agent_writes；做完事用 log_task 回報（含誰交辦、結果、沒做完的）。
--     老闆在小鎮「回報牆」看得到最近的回報。

-- ---------- 關聯種類（固定詞彙） ----------
create table if not exists knowledge.relation_types (
  code        text primary key check (code ~ '^[a-z_]{2,30}$'),
  name_zh     text not null,
  inverse_zh  text not null,
  description text not null,
  sort        int not null default 100
);
insert into knowledge.relation_types (code, name_zh, inverse_zh, description, sort) values
  ('part_of',      '屬於',     '包含',     'A 是 B 的一部分（某份 SOP 屬於某個專案、某堂課屬於某個課程）', 10),
  ('about',        '關於',     '相關卡片', 'A 在講 B 這個實體（人、專案、工具、客戶、主題）', 20),
  ('uses',         '使用',     '被使用於', 'A 用到 B（流程用到某個工具、某篇貼文用到某張圖）', 30),
  ('depends_on',   '依賴',     '被依賴',   '要先有 B，A 才能做', 40),
  ('made_by',      '由誰負責', '負責',     'A 由 B 這個人或部門負責、產出', 50),
  ('references',   '參考',     '被參考',   'A 引用或參考 B', 60),
  ('supersedes',   '取代',     '被取代',   'A 是 B 的新版，B 已經不用了', 70),
  ('duplicate_of', '重複',     '有重複',   'A 和 B 講同一件事，之後要合併', 80),
  ('related_to',   '相關',     '相關',     '上面都不適合時才用', 90)
on conflict (code) do update set name_zh = excluded.name_zh, inverse_zh = excluded.inverse_zh,
  description = excluded.description, sort = excluded.sort;

-- 建議的實體卡種類（只是建議清單，給 AI 和看板參考）
insert into knowledge.settings (key, value) values
  ('entity_kinds', '["person","project","tool","topic","org","course","platform"]'::jsonb)
on conflict (key) do nothing;

-- ---------- 關聯（邊） ----------
create table if not exists knowledge.relations (
  id          bigint generated always as identity primary key,
  from_slug   text not null references knowledge.entries(slug) on update cascade on delete cascade,
  to_slug     text not null references knowledge.entries(slug) on update cascade on delete cascade,
  rel_type    text not null references knowledge.relation_types(code),
  note        text check (note is null or length(note) <= 300),
  created_by  text,
  created_at  timestamptz not null default now(),
  unique (from_slug, to_slug, rel_type),
  check (from_slug <> to_slug)
);
create index if not exists relations_to_idx on knowledge.relations (to_slug);

-- 關聯變了，兩端的卡都要重新備份到雲端硬碟（markdown 裡有「關聯」一段）
create or replace function knowledge.relations_touch_archive() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update knowledge.archive_state a set needs_drive = (e.sensitivity = 'normal'), attempts = 0, updated_at = now()
    from knowledge.entries e
   where a.entry_id = e.id
     and e.slug in (coalesce(new.from_slug, old.from_slug), coalesce(new.to_slug, old.to_slug));
  return null;
end $$;
drop trigger if exists relations_archive on knowledge.relations;
create trigger relations_archive after insert or update or delete on knowledge.relations
  for each row execute function knowledge.relations_touch_archive();

-- 一張卡周圍的圖（最多 2 層），限閱卡不出現
create or replace function knowledge.graph_neighbors(p_slug text, p_depth int default 1, p_limit int default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_depth int := least(greatest(coalesce(p_depth, 1), 1), 2);
  v_nodes text[] := array[p_slug];
  v_frontier text[] := array[p_slug];
  v_next text[];
  i int;
begin
  if not exists (select 1 from knowledge.entries where slug = p_slug and sensitivity = 'normal') then
    return null;
  end if;
  for i in 1..v_depth loop
    select coalesce(array_agg(distinct s), '{}') into v_next from (
      select r.to_slug as s from knowledge.relations r where r.from_slug = any(v_frontier)
      union select r.from_slug from knowledge.relations r where r.to_slug = any(v_frontier)
    ) x
    join knowledge.entries e on e.slug = x.s and e.sensitivity = 'normal'
    where not (x.s = any(v_nodes));
    exit when cardinality(v_next) = 0;
    v_nodes := (v_nodes || v_next)[1:p_limit];
    v_frontier := v_next;
  end loop;
  return jsonb_build_object(
    'center', p_slug,
    'nodes', (select coalesce(jsonb_agg(jsonb_build_object('slug', e.slug, 'kind', e.kind, 'title', e.title, 'department', e.department, 'status', e.status)
                                        order by e.slug), '[]')
                from knowledge.entries e where e.slug = any(v_nodes)),
    'edges', (select coalesce(jsonb_agg(jsonb_build_object('from', r.from_slug, 'to', r.to_slug, 'type', r.rel_type, 'name_zh', t.name_zh, 'note', r.note)
                                        order by r.id), '[]')
                from knowledge.relations r join knowledge.relation_types t on t.code = r.rel_type
               where r.from_slug = any(v_nodes) and r.to_slug = any(v_nodes))
  );
end $$;

-- 整理用：沒有任何關聯的卡、重複待合併的卡、各種關聯的數量
create or replace function knowledge.graph_health()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'cards',        (select count(*) from knowledge.entries where status <> 'outdated'),
    'relations',    (select count(*) from knowledge.relations),
    'entities',     (select count(*) from knowledge.entries
                      where kind in (select jsonb_array_elements_text(value) from knowledge.settings where key = 'entity_kinds')),
    'orphans',      (select coalesce(jsonb_agg(slug order by updated_at desc), '[]') from (
                       select e.slug, e.updated_at from knowledge.entries e
                        where e.status <> 'outdated' and e.kind not in ('log')
                          and not exists (select 1 from knowledge.relations r where r.from_slug = e.slug or r.to_slug = e.slug)
                        order by e.updated_at desc limit 30) o),
    'duplicates',   (select coalesce(jsonb_agg(jsonb_build_object('from', from_slug, 'to', to_slug)), '[]')
                       from knowledge.relations where rel_type = 'duplicate_of'),
    'by_type',      (select coalesce(jsonb_object_agg(rel_type, n), '{}') from (
                       select rel_type, count(*) as n from knowledge.relations group by rel_type) t)
  );
$$;

-- 匯出整個知識庫給 graphify 用（分頁；限閱卡不匯出）
create or replace function knowledge.graph_export(p_after text default '', p_limit int default 200)
returns jsonb language sql stable security definer set search_path = '' as $$
  with page as (
    select e.slug, e.kind, e.title, e.summary, e.content, e.department, e.tags, e.status, e.updated_at
      from knowledge.entries e
     where e.sensitivity = 'normal' and e.slug > coalesce(p_after, '')
     order by e.slug limit least(greatest(coalesce(p_limit, 200), 1), 500)
  )
  select jsonb_build_object(
    'cards', (select coalesce(jsonb_agg(jsonb_build_object(
                'slug', p.slug, 'kind', p.kind, 'title', p.title, 'summary', p.summary, 'content', p.content,
                'department', p.department, 'tags', p.tags, 'status', p.status, 'updated_at', p.updated_at,
                'relations', (select coalesce(jsonb_agg(jsonb_build_object('type', r.rel_type, 'to', r.to_slug) order by r.id), '[]')
                                from knowledge.relations r join knowledge.entries t on t.slug = r.to_slug and t.sensitivity = 'normal'
                               where r.from_slug = p.slug)
              ) order by p.slug), '[]') from page p),
    'next_after', (select max(slug) from page),
    'done', (select count(*) from page) < least(greatest(coalesce(p_limit, 200), 1), 500)
  );
$$;

-- ---------- 寫入紀錄：每一次 AI 寫入都留一筆 ----------
create table if not exists knowledge.agent_writes (
  id           bigint generated always as identity primary key,
  agent_name   text not null,
  agent_client text,
  action       text not null,      -- 例如 register_resource.create、link_resources、upload_file
  target       text not null,      -- entries／relations／files／task_log／drafts…
  slug         text,
  ref_id       bigint,
  created_at   timestamptz not null default now()
);
create index if not exists agent_writes_created_idx on knowledge.agent_writes (created_at desc);

-- ---------- 回報：task_log 加上「誰交辦」「狀態」「沒做完的」 ----------
alter table knowledge.task_log add column if not exists assigned_by text;
alter table knowledge.task_log add column if not exists status text not null default 'done';
alter table knowledge.task_log add column if not exists not_done text;
do $$ begin
  alter table knowledge.task_log add constraint task_log_status_chk check (status in ('done','partial','blocked','failed'));
exception when duplicate_object then null; end $$;

alter table knowledge.relation_types enable row level security;
alter table knowledge.relations      enable row level security;
alter table knowledge.agent_writes   enable row level security;

-- 小鎮「回報牆」：只有 owner 看得到最近的回報（knowledge schema 本身不開放給網頁）
create or replace function public.town_reports(p_limit int default 30)
returns table (id bigint, created_at timestamptz, agent text, client text, assigned_by text, task text,
               status text, result text, not_done text, entry_slugs text[])
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception '只有老闆能看回報牆' using errcode = '42501'; end if;
  return query
    select t.id, t.created_at, t.agent, t.client, t.assigned_by, t.task, t.status, t.result, t.not_done, t.entry_slugs
      from knowledge.task_log t order by t.created_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100);
end $$;
revoke execute on function public.town_reports(int) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.town_reports(int) from anon';
    execute 'grant execute on function public.town_reports(int) to authenticated';
  end if;
end $$;
