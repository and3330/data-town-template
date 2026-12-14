#!/usr/bin/env bash
# 本機驗證 SQL：開一個全新的資料庫 → 套 shim → 依序套 migrations → 跑檢查。
# 用法：PGHOST=... PGPORT=... PGUSER=postgres bash tests/sql/run.sh
# 需要 Postgres 16 以上加 pgvector。pg_cron／pg_net 由 shim 模擬，所以那兩行 create extension 會先拿掉。
set -euo pipefail
cd "$(dirname "$0")/../.."
DB="town_test_$$"
createdb "$DB"
trap 'dropdb --if-exists "$DB" >/dev/null 2>&1 || true' EXIT
psql -q -v ON_ERROR_STOP=1 -d "$DB" -c "create schema if not exists extensions;" -f tests/sql/supabase-shim.sql
for f in supabase/migrations/*.sql; do
  echo "== $f"
  sed -E '/create extension if not exists (pg_cron|pg_net)/d' "$f" | psql -q -v ON_ERROR_STOP=1 -d "$DB" -f -
done
echo "== 再套一次（確認可以重跑）"
for f in supabase/migrations/*.sql; do
  sed -E '/create extension if not exists (pg_cron|pg_net)/d' "$f" | psql -q -v ON_ERROR_STOP=1 -d "$DB" -f -
done
echo "== checks"
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f tests/sql/checks.sql
echo "ALL SQL CHECKS PASSED"
if [ "${KEEP_DB:-}" = "1" ]; then trap - EXIT; echo "kept database: $DB"; fi
