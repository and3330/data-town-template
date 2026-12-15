// Google 雲端硬碟備份：用學員自己的 Google 帳號（OAuth refresh token，權限只有 drive.file：
// 只能看到、改到這個程式自己建的檔案，碰不到雲端硬碟裡其他東西）。
// 第一次執行會自動建「中央知識庫」資料夾，底下每個部門一個子資料夾，每張卡一個 .md 檔。
import { isObj } from "./util.ts";

export interface DriveConfig { clientId: string; clientSecret: string; refreshToken: string; rootName?: string }
const FOLDER = "application/vnd.google-apps.folder";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";

export function driveConfigured(c: Partial<DriveConfig>): c is DriveConfig {
  return !!(c.clientId && c.clientSecret && c.refreshToken);
}

export function createDrive(cfg: DriveConfig, fetchFn: typeof fetch = fetch) {
  let accessToken = "";
  let expiresAt = 0;

  async function token(): Promise<string> {
    if (accessToken && Date.now() < expiresAt - 60_000) return accessToken;
    const res = await fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.clientId, client_secret: cfg.clientSecret,
        refresh_token: cfg.refreshToken, grant_type: "refresh_token",
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !isObj(body) || typeof body.access_token !== "string") {
      const code = isObj(body) && typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
      throw new Error(`Google 授權失敗（${code}）。invalid_grant 通常是授權過期：重跑 scripts/google-auth.mjs，再到 Secrets 換掉 GOOGLE_REFRESH_TOKEN`);
    }
    accessToken = body.access_token;
    expiresAt = Date.now() + Number(body.expires_in ?? 3000) * 1000;
    return accessToken;
  }

  async function call(url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const res = await fetchFn(url, { ...init, headers: { ...(init.headers as Record<string, string> ?? {}), Authorization: `Bearer ${await token()}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = isObj(body) && isObj(body.error) && typeof body.error.message === "string" ? body.error.message.slice(0, 200) : "";
      throw new Error(`Google Drive HTTP ${res.status}${msg ? `：${msg}` : ""}`);
    }
    return body as Record<string, unknown>;
  }

  async function findFolder(name: string, parent: string | null): Promise<string | null> {
    const q = [`name = '${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`, `mimeType = '${FOLDER}'`, "trashed = false",
      parent ? `'${parent}' in parents` : "'root' in parents"].join(" and ");
    const r = await call(`${API}/files?${new URLSearchParams({ q, fields: "files(id,name)", pageSize: "10" })}`);
    const files = Array.isArray(r.files) ? r.files as { id: string }[] : [];
    return files[0]?.id ?? null;
  }

  async function createFolder(name: string, parent: string | null): Promise<string> {
    const r = await call(`${API}/files?fields=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }),
    });
    return String(r.id);
  }

  async function ensureFolder(name: string, parent: string | null): Promise<string> {
    return (await findFolder(name, parent)) ?? await createFolder(name, parent);
  }

  async function exists(fileId: string): Promise<boolean> {
    try {
      const r = await call(`${API}/files/${encodeURIComponent(fileId)}?fields=id,trashed`);
      return r.trashed !== true;
    } catch { return false; }
  }

  // 新增或覆蓋一個 markdown 檔；回傳檔案 id
  async function upsertMarkdown(name: string, parent: string, text: string, existingId: string | null): Promise<string> {
    if (existingId && await exists(existingId)) {
      const r = await call(`${UPLOAD}/files/${encodeURIComponent(existingId)}?uploadType=media&fields=id`, {
        method: "PATCH", headers: { "Content-Type": "text/markdown; charset=UTF-8" }, body: text,
      });
      await call(`${API}/files/${encodeURIComponent(existingId)}?fields=id`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      return String(r.id);
    }
    const boundary = "town" + crypto.randomUUID().replace(/-/g, "");
    const meta = JSON.stringify({ name, parents: [parent], mimeType: "text/markdown" });
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
    const r = await call(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
      method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body,
    });
    return String(r.id);
  }

  // 丟進垃圾桶（限閱或刪掉的卡，舊備份不能留在雲端硬碟）；檔案已經不在就當成功
  async function trash(fileId: string): Promise<void> {
    try {
      await call(`${API}/files/${encodeURIComponent(fileId)}?fields=id`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }),
      });
    } catch (e) {
      if (/HTTP 404/.test(String((e as Error).message))) return;
      throw e;
    }
  }

  return { ensureFolder, upsertMarkdown, trash, rootName: cfg.rootName || "中央知識庫" };
}
export type Drive = ReturnType<typeof createDrive>;
