// 從 Supabase Secrets 讀設定，組出各個服務。金鑰只在這裡讀、只在伺服器端用。
import { createZernio } from "./zernio.ts";
import { createDrive, driveConfigured } from "./gdrive.ts";
import { bunnyConfigured, createBunny } from "./bunny.ts";
import type { ArchiveDeps } from "./archive.ts";

const e = (k: string) => (Deno.env.get(k) ?? "").trim();

export const supabaseUrl = () => e("SUPABASE_URL");
export const anonKey = () => e("SUPABASE_ANON_KEY");

export function zernioFromEnv() {
  return createZernio({ apiKey: e("ZERNIO_API_KEY"), dryRun: e("ZERNIO_DRY_RUN") !== "0", base: e("ZERNIO_API_BASE") || undefined });
}

export function driveFromEnv() {
  const cfg = { clientId: e("GOOGLE_CLIENT_ID"), clientSecret: e("GOOGLE_CLIENT_SECRET"), refreshToken: e("GOOGLE_REFRESH_TOKEN"), rootName: e("GOOGLE_DRIVE_ROOT_NAME") || "中央知識庫" };
  return driveConfigured(cfg) ? createDrive(cfg) : null;
}

export function bunnyFromEnv() {
  const cfg = { storageKey: e("BUNNY_STORAGE_KEY"), zone: e("BUNNY_STORAGE_ZONE"), host: e("BUNNY_STORAGE_HOST") || undefined, cdnBase: e("BUNNY_CDN_BASE") };
  return bunnyConfigured(cfg) ? createBunny(cfg) : null;
}

export function archiveFromEnv(): ArchiveDeps {
  return { openaiKey: e("OPENAI_API_KEY"), drive: driveFromEnv() };
}
