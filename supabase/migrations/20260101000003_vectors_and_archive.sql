-- 03 卡片向量（語意搜尋）＋ 三處存檔（Bunny 檔案、Google 雲端硬碟備份、Supabase 向量）
--
-- 每張知識卡寫進來，資料庫會自動：
--   1. 把卡片切成片段放進 rag_chunks，等 archive-worker 算向量（OpenAI text-embedding-3-small，1536 維）
--   2. 在 archive_state 標記「要備份到 Google 雲端硬碟」，archive-worker 會寫成 中央知識庫/<部門>/<卡片>.md
-- 檔案（圖片、PDF、影片）由 knowledge-mcp 的 upload_file 放到 Bunny，記在 files，並自動產生一張 file 卡片。
-- 限閱卡（sensitivity = restricted）不切段、不算向量、不備份到雲端硬碟。

create table if not exists knowledge.rag_chunks (
  id               bigint generated always as identity primary key,
  source           text not null default 'entry',
  source_key       text not null,
  chunk_index      int  not null,
  title            text not null default '',
  text             text not null,
  sha256           text not null,
  embedding        extensions.vector(1536),
  embedding_model  text,
  meta             jsonb not null default '{}',
  updated_at       timestamptz not null default now(),
  unique (source, source_key, chunk_index)
);
create index if not exists rag_chunks_pending_idx on knowledge.rag_chunks (id) where embedding is null;
create index if not exists rag_chunks_embedding_hnsw on knowledge.rag_chunks
  using hnsw (embedding extensions.vector_cosine_ops);
create index if not exists rag_chunks_text_trgm on knowledge.rag_chunks using gin (text extensions.gin_trgm_ops);

-- 切段：約 800 字一段、前後重疊 100 字，盡量切在換行或句號
create or replace function knowledge.rag_split(p_text text, p_size int default 800, p_overlap int default 100)
returns table (idx int, chunk text)
language plpgsql immutable set search_path = '' as $$
declare
  t text := btrim(regexp_replace(regexp_replace(coalesce(p_text,''), E'\r\n?', E'\n', 'g'), E'\n{3,}', E'\n\n', 'g'));
  n int := char_length(t);
  s int := 1; e int; cut int; i int := 0; ch text;
begin
  if n = 0 then return; end if;
  while s <= n loop
    e := least(s + p_size - 1, n);
    if e < n then
      cut := 0;
      for k in reverse e .. s + (p_size * 6 / 10) loop
        ch := substr(t, k, 1);
        if ch = E'\n' then cut := k; exit; end if;
      end loop;
      if cut = 0 then
        for k in reverse e .. s + (p_size * 6 / 10) loop
          ch := substr(t, k, 1);
          if ch in ('。','！','？','；','.','!','?',';') then cut := k; exit; end if;
        end loop;
      end if;
      if cut > 0 then e := cut; end if;
    end if;
    idx := i; chunk := btrim(substr(t, s, e - s + 1));
    if chunk <> '' then return next; i := i + 1; end if;
    exit when e >= n;
    s := greatest(e + 1 - p_overlap, s + 1);
  end loop;
end $$;

-- 把一張卡同步成片段；內容沒變的片段保留原本的向量
create or replace function knowledge.rag_sync_entry(p_slug text)
returns int language plpgsql security definer set search_path = '' as $$
declare e record; v_n int := 0;
begin
  select slug, kind, title, summary, content, department, status, sensitivity
    into e from knowledge.entries where slug = p_slug;
  if not found or e.sensitivity = 'restricted' then
    delete from knowledge.rag_chunks where source = 'entry' and source_key = p_slug;
    return 0;
  end if;
  with c as (
    select s.idx, s.chunk,
           encode(extensions.digest(coalesce(e.title,'') || E'\n' || s.chunk, 'sha256'), 'hex') as sha
      from knowledge.rag_split(concat_ws(E'\n\n', nullif(btrim(coalesce(e.summary,'')),''), nullif(btrim(coalesce(e.content,'')),''), e.title)) s
  ), up as (
    insert into knowledge.rag_chunks as r (source, source_key, chunk_index, title, text, sha256, meta, updated_at)
    select 'entry', e.slug, c.idx, e.title, c.chunk, c.sha,
           jsonb_build_object('kind', e.kind, 'department', e.department, 'status', e.status), now()
      from c
    on conflict (source, source_key, chunk_index) do update set
      title = excluded.title, text = excluded.text, meta = excluded.meta, updated_at = now(),
      embedding       = case when r.sha256 = excluded.sha256 then r.embedding else null end,
      embedding_model = case when r.sha256 = excluded.sha256 then r.embedding_model else null end,
      sha256 = excluded.sha256
    returning 1
  )
  select count(*) into v_n from up;
  delete from knowledge.rag_chunks where source = 'entry' and source_key = p_slug and chunk_index >= v_n;
  return v_n;
end $$;

-- 混合搜尋：有向量用向量相似度，再加關鍵字比對
create or replace function knowledge.rag_search(p_query text, p_embedding extensions.vector(1536) default null, p_limit int default 8)
returns table (slug text, title text, passage text, score double precision, match text)
language sql stable set search_path = '' as $$
  with v as (
    select c.source_key, c.title, c.text, 1 - (c.embedding operator(extensions.<=>) p_embedding) as score, 'vector'::text as match
      from knowledge.rag_chunks c
     where p_embedding is not null and c.embedding is not null
     order by c.embedding operator(extensions.<=>) p_embedding
     limit least(greatest(coalesce(p_limit, 8), 1), 30) * 2
  ), k as (
    select c.source_key, c.title, c.text, 0.5::double precision as score, 'keyword'::text as match
      from knowledge.rag_chunks c
     where c.text ilike '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
     limit 20
  ), allr as (select * from v union all select * from k),
  best as (
    select distinct on (source_key) source_key, title, text, score, match from allr order by source_key, score desc
  )
  select source_key, title, text, score, match from best order by score desc
  limit least(greatest(coalesce(p_limit, 8), 1), 30);
$$;

-- 備份狀態：每張卡一列
create table if not exists knowledge.archive_state (
  entry_id        uuid primary key references knowledge.entries(id) on delete cascade,
  needs_drive     boolean not null default true,
  drive_file_id   text,
  drive_synced_at timestamptz,
  drive_error     text,
  attempts        int not null default 0,
  updated_at      timestamptz not null default now()
);
create index if not exists archive_state_pending_idx on knowledge.archive_state (updated_at) where needs_drive;

-- 存在 Bunny 的檔案
create table if not exists knowledge.files (
  id            bigint generated always as identity primary key,
  folder        text not null check (folder ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  filename      text not null,
  url           text not null,
  size_bytes    bigint not null,
  sha256        text not null,
  content_type  text,
  entry_slug    text,
  uploaded_by   text,
  created_at    timestamptz not null default now(),
  unique (folder, filename)
);

-- 一般設定（雲端硬碟資料夾 id、排程密碼指紋等，不放金鑰）
create table if not exists knowledge.settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

-- 卡片寫入／修改 → 切段＋標記要備份
create or replace function knowledge.entries_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform knowledge.rag_sync_entry(new.slug);
  if tg_op = 'UPDATE' and new.slug <> old.slug then
    delete from knowledge.rag_chunks where source = 'entry' and source_key = old.slug;
  end if;
  insert into knowledge.archive_state (entry_id, needs_drive, updated_at)
  values (new.id, new.sensitivity = 'normal', now())
  on conflict (entry_id) do update set needs_drive = (new.sensitivity = 'normal'), drive_error = null, attempts = 0, updated_at = now();
  return null;
end $$;
drop trigger if exists entries_archive on knowledge.entries;
create trigger entries_archive after insert or update of slug, title, summary, content, department, kind, status, sensitivity, tags
  on knowledge.entries for each row execute function knowledge.entries_after_write();

create or replace function knowledge.entries_after_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from knowledge.rag_chunks where source = 'entry' and source_key = old.slug;
  return null;
end $$;
drop trigger if exists entries_archive_delete on knowledge.entries;
create trigger entries_archive_delete after delete on knowledge.entries
  for each row execute function knowledge.entries_after_delete();

-- 三處存檔的總覽（第一部分檢查表用）
create or replace function knowledge.archive_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'cards',            (select count(*) from knowledge.entries),
    'chunks',           (select count(*) from knowledge.rag_chunks),
    'chunks_pending',   (select count(*) from knowledge.rag_chunks where embedding is null),
    'drive_pending',    (select count(*) from knowledge.archive_state where needs_drive),
    'drive_errors',     (select count(*) from knowledge.archive_state where needs_drive and drive_error is not null),
    'drive_root_ready', exists (select 1 from knowledge.settings where key = 'drive_root_folder_id'),
    'bunny_files',      (select count(*) from knowledge.files)
  );
$$;

alter table knowledge.rag_chunks    enable row level security;
alter table knowledge.archive_state enable row level security;
alter table knowledge.files         enable row level security;
alter table knowledge.settings      enable row level security;
