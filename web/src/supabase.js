// 瀏覽器只用公開金鑰（anon／publishable key）。資料能不能看、能不能改，由資料庫的 RLS 決定。
import { createClient } from "@supabase/supabase-js";

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY;
if (!SUPABASE_URL || !ANON) {
  document.body.insertAdjacentHTML("afterbegin", '<p class="warn">還沒設定 VITE_SUPABASE_URL／VITE_SUPABASE_ANON_KEY（Vercel 環境變數或 web/.env.local）。</p>');
}
export const supabase = createClient(SUPABASE_URL ?? "https://placeholder.supabase.co", ANON ?? "placeholder");
export const fn = (name) => `${SUPABASE_URL}/functions/v1/${name}`;

export async function callFn(name, body) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(fn(name), {
    method: "POST",
    headers: { "content-type": "application/json", ...(data.session ? { authorization: `Bearer ${data.session.access_token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const fmt = (t) => (t ? new Date(t).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false }) : "");
