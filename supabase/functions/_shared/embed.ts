// 卡片向量：OpenAI text-embedding-3-small（1536 維）。金鑰只放 Supabase Secrets 的 OPENAI_API_KEY。
import { isObj } from "./util.ts";

export const EMBED_MODEL = "text-embedding-3-small";
const MAX_CHARS = 6000;

export async function embedTexts(inputs: string[], key: string, fetchFn: typeof fetch = fetch): Promise<number[][]> {
  if (!key) throw new Error("OPENAI_API_KEY 還沒設定（到 Supabase › Edge Functions › Secrets 自己貼）");
  if (inputs.length === 0) return [];
  let res: Response;
  try {
    res = await fetchFn("https://api.openai.com/v1/embeddings", {
      method: "POST",
      redirect: "manual",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: EMBED_MODEL, input: inputs.map((s) => Array.from(s).slice(0, MAX_CHARS).join("")) }),
    });
  } catch { throw new Error("連不到 OpenAI"); }
  const body = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403) throw new Error(`OpenAI 拒絕（HTTP ${res.status}），請檢查 OPENAI_API_KEY`);
  if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
  const data = isObj(body) && Array.isArray(body.data) ? body.data as Record<string, unknown>[] : [];
  const out = [...data].sort((a, b) => Number(a.index) - Number(b.index)).map((d) => d.embedding);
  if (out.length !== inputs.length || !out.every((v) => Array.isArray(v) && v.length === 1536)) throw new Error("OpenAI 回傳格式不對");
  return out as number[][];
}

export const toVectorLiteral = (v: number[]) => `[${v.join(",")}]`;
