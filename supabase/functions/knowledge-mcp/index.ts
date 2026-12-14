// 中央知識庫 MCP 伺服器。網址：https://<專案代號>.supabase.co/functions/v1/knowledge-mcp
// 這支函式不用 Supabase 的登入（verify_jwt=false），改用自己的通行碼（Authorization: Bearer）。
import { getSql } from "../_shared/db.ts";
import { archiveFromEnv, bunnyFromEnv } from "../_shared/deps.ts";
import { createKnowledgeMcp } from "./mcp.ts";

Deno.serve(createKnowledgeMcp({ sql: getSql(), archive: archiveFromEnv(), bunny: bunnyFromEnv() }));
