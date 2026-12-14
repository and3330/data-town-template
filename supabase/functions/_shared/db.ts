// 資料庫連線：Edge Function 直接用 SUPABASE_DB_URL（Supabase 自動提供），
// 所以 knowledge schema 不需要對外開放，瀏覽器也碰不到。
import postgres from "npm:postgres@3.4.5";

// deno-lint-ignore no-explicit-any
export type Sql = any;

let cached: Sql | null = null;
export function getSql(): Sql {
  if (!cached) {
    const url = Deno.env.get("SUPABASE_DB_URL");
    if (!url) throw new Error("SUPABASE_DB_URL 不存在（Supabase Edge Function 應該會自動提供）");
    cached = postgres(url, { prepare: false, max: 3, idle_timeout: 20, connect_timeout: 10 });
  }
  return cached;
}
