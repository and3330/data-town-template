// 登入身分檢查（給 social-send、kb-admin 用）
// 1. 拿瀏覽器送來的 Supabase 登入 JWT，請 Supabase Auth 驗證（簽章由 Supabase 檢查）
// 2. 驗證通過後才讀 JWT 裡的 aal（有沒有完成兩步驟驗證）
import { HttpError, isObj } from "./util.ts";

export interface AuthedUser { id: string; email: string | null; aal: string }

function decodePayload(jwt: string): Record<string, unknown> {
  const part = jwt.split(".")[1] ?? "";
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))); }
  catch { return {}; }
}

export async function verifyUser(jwt: string, opts: { supabaseUrl: string; anonKey: string; fetchFn?: typeof fetch }): Promise<AuthedUser> {
  if (!jwt || jwt.split(".").length !== 3) throw new HttpError(401, "請先登入");
  const f = opts.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await f(`${opts.supabaseUrl.replace(/\/$/, "")}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${jwt}`, apikey: opts.anonKey },
    });
  } catch { throw new HttpError(503, "暫時連不到登入服務"); }
  if (!res.ok) throw new HttpError(401, "登入已過期，請重新登入");
  const body = await res.json().catch(() => null);
  if (!isObj(body) || typeof body.id !== "string") throw new HttpError(401, "登入資料不完整，請重新登入");
  const payload = decodePayload(jwt);
  if (payload.sub !== body.id) throw new HttpError(401, "登入資料不一致，請重新登入");
  return { id: body.id, email: typeof body.email === "string" ? body.email : null, aal: String(payload.aal ?? "aal1") };
}
