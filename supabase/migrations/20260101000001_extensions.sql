-- 01 擴充功能
-- Supabase 預設已經有 extensions schema。這幾個在 Supabase 都是內建可開的。
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists vector   with schema extensions;
create extension if not exists pg_trgm  with schema extensions;
