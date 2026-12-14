// 中央知識庫大樓的後台 API（申請通行碼、核准、管理通行碼、外部 MCP 整合）。
import { getSql } from "../_shared/db.ts";
import { anonKey, supabaseUrl } from "../_shared/deps.ts";
import { kbAdminHandler } from "../_shared/kbadmin.ts";

Deno.serve(kbAdminHandler({ sql: getSql(), supabaseUrl: supabaseUrl(), anonKey: anonKey() }));
