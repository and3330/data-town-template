-- 06 排程：每小時同步社群（social-sync）、每 10 分鐘補做存檔（archive-worker）
-- 函式部署好之後，由 Claude Code 執行一次：
--   select knowledge.setup_schedules('https://<你的專案代號>.supabase.co');
-- 排程用的密碼由資料庫自己產生、存在 Vault，畫面上不會出現；Edge Function 只比對它的指紋。
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create or replace function knowledge.setup_schedules(p_base_url text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_secret text; v_id uuid; v_base text := rtrim(p_base_url, '/');
begin
  if v_base !~ '^https://[a-z0-9]+\.supabase\.co$' then
    raise exception '網址要長得像 https://abcdefgh.supabase.co';
  end if;
  select id into v_id from vault.secrets where name = 'town_cron_secret';
  if v_id is null then
    v_secret := encode(extensions.gen_random_bytes(32), 'hex');
    perform vault.create_secret(v_secret, 'town_cron_secret', 'pg_cron → Edge Function');
  else
    select decrypted_secret into v_secret from vault.decrypted_secrets where id = v_id;
  end if;
  insert into knowledge.settings (key, value) values
    ('cron_secret_sha256', to_jsonb(encode(extensions.digest(v_secret, 'sha256'), 'hex'))),
    ('functions_base_url', to_jsonb(v_base || '/functions/v1'))
  on conflict (key) do update set value = excluded.value, updated_at = now();

  perform cron.schedule('town-social-sync', '7 * * * *', format(
    $c$select net.http_post(url := %L, headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',
       (select decrypted_secret from vault.decrypted_secrets where name = 'town_cron_secret')), body := '{}'::jsonb)$c$,
    v_base || '/functions/v1/social-sync'));
  perform cron.schedule('town-archive-worker', '*/10 * * * *', format(
    $c$select net.http_post(url := %L, headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',
       (select decrypted_secret from vault.decrypted_secrets where name = 'town_cron_secret')), body := '{}'::jsonb)$c$,
    v_base || '/functions/v1/archive-worker'));
  return jsonb_build_object('ok', true, 'jobs', array['town-social-sync (每小時第 7 分)', 'town-archive-worker (每 10 分鐘)']);
end $$;
revoke all on function knowledge.setup_schedules(text) from public;
