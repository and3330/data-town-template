#!/usr/bin/env bash
# 建一個全新的本機測試資料庫並套好所有 migration，最後印出資料庫名稱。
# 用法：DB=town_node_test bash tests/sql/setup-db.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
DB="${DB:-town_test_$$}"
export PGOPTIONS="-c client_min_messages=warning"
dropdb --if-exists "$DB" >/dev/null 2>&1 || true
createdb "$DB"
psql -q -v ON_ERROR_STOP=1 -d "$DB" -c "create schema if not exists extensions;" -f tests/sql/supabase-shim.sql >/dev/null
for f in supabase/migrations/*.sql; do
  sed -E '/create extension if not exists (pg_cron|pg_net)/d' "$f" | psql -q -v ON_ERROR_STOP=1 -d "$DB" -f - >/dev/null
done
echo "$DB"
