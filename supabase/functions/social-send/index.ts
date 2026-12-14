// 小鎮按鈕（核准、退回、撤回、改期、回覆）→ 這裡 → Zernio。只有 owner 能用。
// 部署：verify_jwt 關掉（supabase/config.toml 已設定），在函式裡自己檢查登入和角色。
import { getSql } from "../_shared/db.ts";
import { anonKey, supabaseUrl, zernioFromEnv } from "../_shared/deps.ts";
import { socialSendHandler } from "../_shared/handlers.ts";

Deno.serve(socialSendHandler({ sql: getSql(), zernio: zernioFromEnv(), supabaseUrl: supabaseUrl(), anonKey: anonKey() }));
