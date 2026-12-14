// 每 10 分鐘由 pg_cron 呼叫：補算卡片向量、把還沒備份的卡片寫到 Google 雲端硬碟「中央知識庫」資料夾。
import { getSql } from "../_shared/db.ts";
import { archiveFromEnv } from "../_shared/deps.ts";
import { archiveWorkerHandler } from "../_shared/handlers.ts";

Deno.serve(archiveWorkerHandler({ sql: getSql(), archive: archiveFromEnv() }));
