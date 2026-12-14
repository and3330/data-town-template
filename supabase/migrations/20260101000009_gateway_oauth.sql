-- 09 外部整合：「登入授權」型（OAuth）
--   有些服務（Notion、Linear、Figma、Canva…）不給 API 金鑰，要用帳號登入、按同意。
--   流程：老闆在管理後台按「登入授權」→ 跳到對方登入頁 → 同意 → 對方把瀏覽器導回 kb-admin → kb-admin 換到權杖，存進 Vault。
--   權杖（access_token／refresh_token）和金鑰一樣只存在 Vault，這張表只存「去哪裡換權杖」這種公開資訊。
-- 可以重複執行。

alter table knowledge.gateway_connectors drop constraint if exists gateway_connectors_auth_type_check;
alter table knowledge.gateway_connectors add constraint gateway_connectors_auth_type_check
  check (auth_type in ('public','key','oauth'));

-- oauth：授權端點、權杖端點、client_id、scope、resource（都不是秘密）
-- oauth_pending：按下「登入授權」後 15 分鐘內有效的一次性資料（state、PKCE verifier），用完就清掉
-- catalog_key：從管理後台的服務目錄接的，記下是哪一個
alter table knowledge.gateway_connectors add column if not exists oauth jsonb;
alter table knowledge.gateway_connectors add column if not exists oauth_pending jsonb;
alter table knowledge.gateway_connectors add column if not exists catalog_key text
  check (catalog_key is null or catalog_key ~ '^[a-z0-9-]{1,40}$');
create index if not exists gateway_connectors_oauth_state_idx
  on knowledge.gateway_connectors ((oauth_pending->>'state')) where oauth_pending is not null;
