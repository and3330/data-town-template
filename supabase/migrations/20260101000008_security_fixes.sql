-- 08 安全修正（2026-12-15）
--   1. 外部整合：會改東西的工具（發文、寄信、刪除…）預設關閉，要老闆在管理後台對那個整合打開才會出現
--   2. 雲端硬碟：卡片改成限閱或被刪除時，把雲端硬碟上的舊備份丟進垃圾桶
--   3. 通行碼申請：每個名稱每小時最多 3 筆，整個系統每小時最多 30 筆（避免被別人一次灌滿）
--   4. 卡片狀態多一種 unverified（推測、還沒查證的事）
-- 已經跑過 0001–0007 的專案，直接 db push 這一個檔就好；可以重複執行。

-- 1. 外部整合：要不要開放會改東西的工具（預設不開）
alter table knowledge.gateway_connectors
  add column if not exists allow_write_tools boolean not null default false;

-- 2. 雲端硬碟舊備份待刪清單（archive-worker 會把它們丟進垃圾桶）
create table if not exists knowledge.drive_trash (
  drive_file_id text primary key,
  reason        text not null,
  attempts      int not null default 0,
  last_error    text,
  created_at    timestamptz not null default now()
);
alter table knowledge.drive_trash enable row level security;

create or replace function knowledge.entries_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_old_file text;
begin
  perform knowledge.rag_sync_entry(new.slug);
  if tg_op = 'UPDATE' and new.slug <> old.slug then
    delete from knowledge.rag_chunks where source = 'entry' and source_key = old.slug;
  end if;
  -- 改成限閱：雲端硬碟上的舊備份要丟掉
  if new.sensitivity <> 'normal' then
    select drive_file_id into v_old_file from knowledge.archive_state where entry_id = new.id;
    if v_old_file is not null then
      insert into knowledge.drive_trash (drive_file_id, reason) values (v_old_file, 'restricted:' || new.slug)
      on conflict (drive_file_id) do nothing;
    end if;
  end if;
  insert into knowledge.archive_state (entry_id, needs_drive, updated_at)
  values (new.id, new.sensitivity = 'normal', now())
  on conflict (entry_id) do update set needs_drive = (new.sensitivity = 'normal'), drive_error = null, attempts = 0, updated_at = now(),
    drive_file_id = case when new.sensitivity = 'normal' then knowledge.archive_state.drive_file_id else null end;
  return null;
end $$;

-- 刪卡：在 archive_state 被連帶刪掉之前，先記下雲端硬碟的檔案
create or replace function knowledge.entries_before_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_old_file text;
begin
  select drive_file_id into v_old_file from knowledge.archive_state where entry_id = old.id;
  if v_old_file is not null then
    insert into knowledge.drive_trash (drive_file_id, reason) values (v_old_file, 'deleted:' || old.slug)
    on conflict (drive_file_id) do nothing;
  end if;
  return old;
end $$;
drop trigger if exists entries_drive_trash on knowledge.entries;
create trigger entries_drive_trash before delete on knowledge.entries
  for each row execute function knowledge.entries_before_delete();

create or replace function knowledge.archive_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'cards',            (select count(*) from knowledge.entries),
    'chunks',           (select count(*) from knowledge.rag_chunks),
    'chunks_pending',   (select count(*) from knowledge.rag_chunks where embedding is null),
    'drive_pending',    (select count(*) from knowledge.archive_state where needs_drive),
    'drive_errors',     (select count(*) from knowledge.archive_state where needs_drive and drive_error is not null),
    'drive_trash_pending', (select count(*) from knowledge.drive_trash),
    'drive_root_ready', exists (select 1 from knowledge.settings where key = 'drive_root_folder_id'),
    'bunny_files',      (select count(*) from knowledge.files)
  );
$$;

-- 3. 通行碼申請：分名稱限流
create or replace function knowledge.request_access(p_name text, p_sha256 text, p_purpose text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if (select count(*) from knowledge.agent_requests where created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('ok', false, 'error', '這一小時的申請太多了，請晚點再試');
  end if;
  if (select count(*) from knowledge.agent_requests
       where agent_name = lower(btrim(p_name)) and created_at > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('ok', false, 'error', '這個名稱這一小時已經申請 3 次了，請晚點再試');
  end if;
  if exists (select 1 from knowledge.agent_requests where token_sha256 = p_sha256)
     or exists (select 1 from knowledge.agent_tokens where token_sha256 = p_sha256) then
    return jsonb_build_object('ok', false, 'error', '這組通行碼已經申請過了');
  end if;
  insert into knowledge.agent_requests (agent_name, purpose, token_sha256)
  values (lower(btrim(p_name)), btrim(p_purpose), p_sha256) returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
exception when check_violation then
  return jsonb_build_object('ok', false, 'error', '名稱要 2–40 個小寫英數或 -，用途 1–300 字，指紋要 64 位十六進位');
end $$;

-- 4. 卡片狀態多一種：unverified（推測、還沒查證）
alter table knowledge.entries drop constraint if exists entries_status_check;
alter table knowledge.entries add constraint entries_status_check
  check (status in ('active','unverified','draft','outdated'));
