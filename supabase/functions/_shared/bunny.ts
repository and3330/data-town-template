// Bunny Storage：學員自己的 Bunny 帳號當雲端空間，放圖片、PDF、影片等檔案。
// 金鑰（Storage Zone 的 Password）只放 Supabase Secrets 的 BUNNY_STORAGE_KEY，只送往 Bunny 的 storage 主機。
// 規則：檔名「日期-名稱.副檔名」、不覆蓋（同名就拒絕）、不刪除。
import { assertPublicHost, HttpError, isObj, safeHttpsUrl, sha256Hex } from "./util.ts";

export interface BunnyConfig { storageKey: string; zone: string; host?: string; cdnBase: string; maxBytes?: number }

export const BUNNY_TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav",
  pdf: "application/pdf", md: "text/markdown", txt: "text/plain", csv: "text/csv", json: "application/json",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export const FILENAME_RE = new RegExp(`^20\\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])-[a-z0-9][a-z0-9._-]{0,120}\\.(${Object.keys(BUNNY_TYPES).join("|")})$`);
export const FOLDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function bunnyConfigured(c: Partial<BunnyConfig>): c is BunnyConfig {
  return !!(c.storageKey && c.zone && c.cdnBase);
}

export function createBunny(cfg: BunnyConfig, fetchFn: typeof fetch = fetch) {
  const host = (cfg.host || "storage.bunnycdn.com").trim();
  if (!/^([a-z0-9-]+\.)?storage\.bunnycdn\.com$/.test(host)) throw new HttpError(500, "BUNNY_STORAGE_HOST 要是 Bunny 的 storage 主機，例如 sg.storage.bunnycdn.com");
  const cdn = cfg.cdnBase.replace(/\/$/, "");
  if (!/^https:\/\/[a-z0-9.-]+$/.test(cdn)) throw new HttpError(500, "BUNNY_CDN_BASE 要像 https://你的名稱.b-cdn.net");
  const maxBytes = cfg.maxBytes ?? 50 * 1024 * 1024;
  const storageUrl = (path: string) => `https://${host}/${encodeURIComponent(cfg.zone)}/${path}`;
  const publicUrl = (folder: string, name: string) => `${cdn}/${folder}/${name}`;

  const send = async (url: string, init: RequestInit) => {
    try {
      return await fetchFn(url, { ...init, redirect: "manual", headers: { ...(init.headers as Record<string, string> ?? {}), AccessKey: cfg.storageKey } });
    } catch { throw new HttpError(502, "連不到 Bunny"); }
  };

  function check(folder: unknown, name: unknown) {
    if (typeof folder !== "string" || !FOLDER_RE.test(folder)) throw new HttpError(400, "folder 只能用小寫英數和 -，例如 uploads、post-images");
    if (typeof name !== "string" || !FILENAME_RE.test(name)) throw new HttpError(400, "檔名要像 2026-12-14-refund-flow.pdf（日期-名稱.副檔名，小寫英數 . _ -）");
    return { folder, name };
  }

  async function list(folder: string) {
    if (!FOLDER_RE.test(folder)) throw new HttpError(400, "folder 格式不對");
    const res = await send(storageUrl(`${folder}/`), { method: "GET", headers: { Accept: "application/json" } });
    if (res.status === 401 || res.status === 403) throw new HttpError(502, "Bunny 拒絕（請檢查 BUNNY_STORAGE_KEY 是不是 Storage Zone 的 Password）");
    if (res.status === 404) return [];
    if (!res.ok) throw new HttpError(502, `Bunny HTTP ${res.status}`);
    const body = await res.json().catch(() => null);
    if (!Array.isArray(body)) return [];
    return body.filter((o) => isObj(o) && o.IsDirectory !== true && typeof o.ObjectName === "string")
      .map((o) => ({ name: String(o.ObjectName), size: Number(o.Length) || 0, last_changed: o.LastChanged, url: publicUrl(folder, String(o.ObjectName)) }));
  }

  async function put(folderIn: unknown, nameIn: unknown, bytes: Uint8Array) {
    const { folder, name } = check(folderIn, nameIn);
    if (!bytes.byteLength) throw new HttpError(400, "檔案是空的");
    if (bytes.byteLength > maxBytes) throw new HttpError(413, `檔案太大（上限 ${Math.floor(maxBytes / 1024 / 1024)} MB）`);
    if ((await list(folder)).some((o) => o.name === name)) throw new HttpError(409, `已經有同名檔案：${publicUrl(folder, name)}，請換個檔名`);
    const sha256 = await sha256Hex(bytes);
    const res = await send(storageUrl(`${folder}/${name}`), {
      method: "PUT", headers: { "Content-Type": "application/octet-stream", Checksum: sha256.toUpperCase() }, body: bytes as BodyInit,
    });
    if (res.status === 401 || res.status === 403) throw new HttpError(502, "Bunny 拒絕（請檢查 BUNNY_STORAGE_KEY）");
    if (res.status !== 201 && !res.ok) throw new HttpError(502, `Bunny HTTP ${res.status}`);
    const ext = name.slice(name.lastIndexOf(".") + 1);
    return { folder, filename: name, url: publicUrl(folder, name), size: bytes.byteLength, sha256, content_type: BUNNY_TYPES[ext] };
  }

  async function readCapped(stream: ReadableStream<Uint8Array> | null): Promise<Uint8Array> {
    if (!stream) return new Uint8Array();
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new HttpError(413, `檔案太大（上限 ${Math.floor(maxBytes / 1024 / 1024)} MB）`); }
      chunks.push(value);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.byteLength; }
    return out;
  }

  // 從公開 https 網址下載再轉存（自己處理轉址，每一跳都檢查不是內網）
  async function fetchUrl(raw: string): Promise<Uint8Array> {
    let u = safeHttpsUrl(raw);
    for (let hop = 0; hop < 4; hop++) {
      await assertPublicHost(u);
      let res: Response;
      try { res = await fetchFn(u.toString(), { redirect: "manual" }); } catch { throw new HttpError(502, "連不到來源網址"); }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const next = res.headers.get("location");
        await res.body?.cancel();
        if (!next) throw new HttpError(502, "來源網址轉址但沒有目的地");
        u = safeHttpsUrl(new URL(next, u).toString());
        continue;
      }
      if (!res.ok) { await res.body?.cancel(); throw new HttpError(502, `來源網址回 HTTP ${res.status}`); }
      return await readCapped(res.body);
    }
    throw new HttpError(502, "來源網址轉址太多次");
  }

  return { list, put, fetchUrl, readCapped, check, publicUrl, maxBytes };
}
export type Bunny = ReturnType<typeof createBunny>;
