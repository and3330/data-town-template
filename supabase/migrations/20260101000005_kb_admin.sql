-- 05 「中央知識庫」大樓：AI 申請加入、管理員、操作紀錄、外部 MCP 整合

-- AI 申請加入（不用登入就能申請，但只收指紋）
create table if not exists knowledge.agent_requests (
  id            bigint generated always as identity primary key,
  agent_name    text not null check (agent_name ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  purpose       text not null check (length(purpose) between 1 and 300),
  token_sha256  text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  status        text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by    uuid,
  decided_at    timestamptz,
  created_at    timestamptz not null default now()
);

-- 申請：同一個指紋只能一次；整個系統每小時最多 10 筆
create or replace function knowledge.request_access(p_name text, p_sha256 text, p_purpose text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if (select count(*) from knowledge.agent_requests where created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('ok', false, 'error', '這一小時的申請太多了，請晚點再試');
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

-- 大樓管理員（Supabase Auth 的 user id）
create table if not exists knowledge.panel_admins (
  user_id     uuid primary key,
  note        text,
  created_at  timestamptz not null default now()
);

-- 大樓操作紀錄
create table if not exists knowledge.admin_audit (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  actor   text not null,
  action  text not null,
  target  text,
  detail  jsonb not null default '{}'
);

-- 接進來的外部 MCP（金鑰存在 Supabase Vault，這裡只存 vault 的 id）
create table if not exists knowledge.gateway_connectors (
  id                bigint generated always as identity primary key,
  slug              text not null unique check (slug ~ '^[a-z][a-z0-9]{1,19}$'),
  name              text not null,
  url               text not null check (url ~ '^https://'),
  auth_type         text not null default 'public' check (auth_type in ('public','key')),
  header_name       text not null default 'Authorization' check (header_name ~ '^[A-Za-z][A-Za-z0-9-]{0,40}$'),
  header_prefix     text not null default 'Bearer ',
  secret_id         uuid,
  enabled           boolean not null default true,
  tools             jsonb not null default '[]',
  tools_checked_at  timestamptz,
  last_error        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- 每次經由知識庫轉呼叫外部 MCP 都記一筆
create table if not exists knowledge.gateway_calls (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  agent_name  text not null,
  client      text,
  slug        text not null,
  tool        text not null,
  ok          boolean not null
);

-- 外部 MCP 金鑰：寫進 Vault、讀出來只給 Edge Function 用
create or replace function knowledge.connector_set_key(p_slug text, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old uuid; v_new uuid;
begin
  select secret_id into v_old from knowledge.gateway_connectors where slug = p_slug;
  if not found then raise exception 'connector not found'; end if;
  if v_old is not null then
    perform vault.update_secret(v_old, p_key);
  else
    v_new := vault.create_secret(p_key, 'mcp-connector-' || p_slug, 'external MCP key for ' || p_slug);
    update knowledge.gateway_connectors set secret_id = v_new, updated_at = now() where slug = p_slug;
  end if;
end $$;
revoke all on function knowledge.connector_set_key(text, text) from public;

create or replace function knowledge.connector_get_key(p_slug text)
returns text language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret from vault.decrypted_secrets s
    join knowledge.gateway_connectors c on c.secret_id = s.id
   where c.slug = p_slug;
$$;
revoke all on function knowledge.connector_get_key(text) from public;

alter table knowledge.agent_requests     enable row level security;
alter table knowledge.panel_admins       enable row level security;
alter table knowledge.admin_audit        enable row level security;
alter table knowledge.gateway_connectors enable row level security;
alter table knowledge.gateway_calls      enable row level security;
