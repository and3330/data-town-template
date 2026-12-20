// 存檔流程（knowledge-mcp 寫完卡片會立刻跑一次，archive-worker 每 10 分鐘補跑）：
//   1. 卡片片段算向量 → knowledge.rag_chunks.embedding
//   2. 卡片寫成 markdown → Google 雲端硬碟「中央知識庫/<部門>/」
//      伺服器有 Google 金鑰（舊版做法）就在這裡自動存；沒有就留給 AI 用自己的雲端硬碟連接器存
//      （knowledge-mcp 的 drive_backup_pending／drive_backup_done）。
// Bunny 是在上傳檔案的當下就存好（見 knowledge-mcp 的 upload_file），這裡不用再處理。
import type { Drive } from "./gdrive.ts";
import { EMBED_MODEL, embedTexts, toVectorLiteral } from "./embed.ts";
import { safeMessage } from "./util.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;
export interface ArchiveDeps { openaiKey: string; drive: Drive | null; fetchFn?: typeof fetch }
export interface ArchiveResult {
  embedded: number; embed_pending: number; embed_error?: string;
  drive_saved: number; drive_pending: number; drive_error?: string;
  drive_by_ai?: boolean; // 伺服器沒有 Google 金鑰：備份交給 AI 的雲端硬碟連接器
}

const BATCH = 64;

export function cardMarkdown(e: Record<string, unknown>): string {
  const lines = [
    `# ${e.title}`,
    "",
    `- 卡片：\`${e.slug}\``,
    `- 種類：${e.kind}｜部門：${e.department_name ?? e.department}｜狀態：${e.status}`,
    `- 最後更新：${new Date(String(e.updated_at)).toISOString()}${e.updated_by ? `（${e.updated_by}）` : ""}`,
  ];
  if (Array.isArray(e.tags) && e.tags.length) lines.push(`- 標籤：${(e.tags as string[]).join("、")}`);
  if (e.source_url) lines.push(`- 來源：${e.source_url}`);
  if (e.summary) lines.push("", "## 摘要", "", String(e.summary));
  if (e.content) lines.push("", "## 內容", "", String(e.content));
  // 知識圖譜：用 [[slug]] 寫關聯，graphify 和 Obsidian 都能看懂
  const rels = Array.isArray(e.relations) ? (e.relations as { dir: string; name_zh: string; slug: string; title: string }[]) : [];
  if (rels.length) {
    lines.push("", "## 關聯", "");
    for (const r of rels) lines.push(`- ${r.name_zh}：[[${r.slug}]] ${r.title}`);
  }
  lines.push("", "---", "這個檔案由數據小鎮自動備份；要修改請改知識庫裡的卡片，這裡會自動更新。", "");
  return lines.join("\n");
}

export const driveFileName = (slug: string) => `${slug.replace(/:/g, "__")}.md`;
export const DRIVE_ROOT_NAME = "中央知識庫";
export const driveFolderName = (e: Record<string, unknown>) => `${e.department_name}（${e.department}）`;

// 一張卡的關聯（雙向），寫進備份的「關聯」段落。限閱卡不會出現。
export async function cardRelations(sql: Sql, slug: string) {
  return await sql`
    select t.name_zh, r.to_slug as slug, x.title from knowledge.relations r
      join knowledge.relation_types t on t.code = r.rel_type
      join knowledge.entries x on x.slug = r.to_slug and x.sensitivity = 'normal'
     where r.from_slug = ${slug}
    union all
    select t.inverse_zh, r.from_slug, x.title from knowledge.relations r
      join knowledge.relation_types t on t.code = r.rel_type
      join knowledge.entries x on x.slug = r.from_slug and x.sensitivity = 'normal'
     where r.to_slug = ${slug}
    order by 1, 2`;
}

export async function runArchive(sql: Sql, deps: ArchiveDeps, opts: { slugs?: string[]; limit?: number } = {}): Promise<ArchiveResult> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const slugs = opts.slugs && opts.slugs.length ? opts.slugs : null;
  const result: ArchiveResult = { embedded: 0, embed_pending: 0, drive_saved: 0, drive_pending: 0 };

  // 1. 向量
  try {
    const pending = slugs
      ? await sql`select id, sha256, title, text from knowledge.rag_chunks where embedding is null and source_key = any(${slugs}) order by id limit ${limit}`
      : await sql`select id, sha256, title, text from knowledge.rag_chunks where embedding is null order by id limit ${limit}`;
    for (let i = 0; i < pending.length; i += BATCH) {
      const batch = pending.slice(i, i + BATCH);
      const vectors = await embedTexts(batch.map((c: Record<string, string>) => `${c.title}\n${c.text}`), deps.openaiKey, deps.fetchFn);
      for (let j = 0; j < batch.length; j++) {
        const r = await sql`update knowledge.rag_chunks set embedding = ${toVectorLiteral(vectors[j])}::extensions.vector,
                              embedding_model = ${EMBED_MODEL}
                            where id = ${batch[j].id} and sha256 = ${batch[j].sha256} and embedding is null`;
        result.embedded += r.count;
      }
    }
  } catch (e) {
    result.embed_error = safeMessage(e);
  }

  // 2. Google 雲端硬碟
  if (!deps.drive) {
    result.drive_by_ai = true; // 不是錯誤：等 AI 用自己的雲端硬碟連接器來存
  } else {
    try {
      const drive = deps.drive;
      const [rootRow] = await sql`select value #>> '{}' as id from knowledge.settings where key = 'drive_root_folder_id'`;
      let rootId: string = rootRow?.id ?? "";
      if (!rootId) {
        rootId = await drive.ensureFolder(drive.rootName, null);
        await sql`insert into knowledge.settings (key, value) values ('drive_root_folder_id', ${sql.json(rootId)})
                  on conflict (key) do update set value = excluded.value, updated_at = now()`;
      }
      const [mapRow] = await sql`select value from knowledge.settings where key = 'drive_department_folders'`;
      const folders: Record<string, string> = { ...(mapRow?.value ?? {}) };

      const rows = slugs
        ? await sql`select e.*, e.updated_at::text as updated_at_raw, a.updated_at::text as state_raw, d.name_zh as department_name, a.drive_file_id from knowledge.archive_state a
                      join knowledge.entries e on e.id = a.entry_id join knowledge.departments d on d.code = e.department
                     where a.needs_drive and e.sensitivity = 'normal' and e.slug = any(${slugs}) limit ${limit}`
        : await sql`select e.*, e.updated_at::text as updated_at_raw, a.updated_at::text as state_raw, d.name_zh as department_name, a.drive_file_id from knowledge.archive_state a
                      join knowledge.entries e on e.id = a.entry_id join knowledge.departments d on d.code = e.department
                     where a.needs_drive and e.sensitivity = 'normal' and a.attempts < 5
                     order by a.updated_at limit ${limit}`;
      // 先清掉限閱或已刪除卡片在雲端硬碟上的舊備份
      const trash = await sql`select drive_file_id from knowledge.drive_trash where attempts < 5 order by created_at limit ${limit}`;
      for (const t of trash) {
        try {
          await drive.trash(t.drive_file_id);
          await sql`delete from knowledge.drive_trash where drive_file_id = ${t.drive_file_id}`;
        } catch (err) {
          await sql`update knowledge.drive_trash set attempts = attempts + 1, last_error = ${safeMessage(err)} where drive_file_id = ${t.drive_file_id}`;
          result.drive_error = safeMessage(err);
        }
      }

      for (const e of rows) {
        try {
          let folderId = folders[e.department];
          if (!folderId) {
            folderId = await drive.ensureFolder(driveFolderName(e), rootId);
            folders[e.department] = folderId;
            await sql`insert into knowledge.settings (key, value) values ('drive_department_folders', ${sql.json(folders)})
                      on conflict (key) do update set value = excluded.value, updated_at = now()`;
          }
          e.relations = await cardRelations(sql, e.slug);
          const fileId = await drive.upsertMarkdown(driveFileName(e.slug), folderId, cardMarkdown(e), e.drive_file_id ?? null);
          // 只有在卡片和關聯都沒有再被改過的情況下才標記完成
          await sql`update knowledge.archive_state a set needs_drive = false, drive_file_id = ${fileId},
                      drive_synced_at = now(), drive_error = null, attempts = 0
                     where a.entry_id = ${e.id}
                       and (select updated_at::text from knowledge.entries where id = ${e.id}) = ${e.updated_at_raw}
                       and a.updated_at::text = ${e.state_raw}`;
          result.drive_saved++;
        } catch (err) {
          await sql`update knowledge.archive_state set attempts = attempts + 1, drive_error = ${safeMessage(err)} where entry_id = ${e.id}`;
          result.drive_error = safeMessage(err);
        }
      }
    } catch (e) {
      result.drive_error = safeMessage(e);
    }
  }

  const [p] = await sql`select (select count(*) from knowledge.rag_chunks where embedding is null)::int as embed_pending,
                               (select count(*) from knowledge.archive_state where needs_drive)::int as drive_pending`;
  result.embed_pending = p.embed_pending;
  result.drive_pending = p.drive_pending;
  return result;
}
