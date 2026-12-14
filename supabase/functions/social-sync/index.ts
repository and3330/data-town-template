// 每小時由 pg_cron 呼叫：更新已排程貼文的狀態、抓社群數據、把新留言和私訊放進審批中心（不自動回）。
import { getSql } from "../_shared/db.ts";
import { zernioFromEnv } from "../_shared/deps.ts";
import { socialSyncHandler } from "../_shared/handlers.ts";

Deno.serve(socialSyncHandler({ sql: getSql(), zernio: zernioFromEnv() }));
