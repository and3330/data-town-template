# 數據小鎮＋中央知識庫（範本）

把這個 repo 複製一份，用 Claude Code 打開，它會照 `CLAUDE.md` 一步一步帶你建好：

- **中央知識庫**：資料存成卡片（Supabase），自動算向量，可以用意思搜尋。
- **三處存檔**：每張卡自動備份到你的 Google 雲端硬碟「中央知識庫」資料夾；檔案放在你的 Bunny.net 空間。
- **知識圖譜**：卡片用固定的關聯串起來；可以用 graphify 畫成圖。
- **AI 都走同一套規矩**：Claude Code、Grok Bot 先查知識庫，做完寫回卡片、記任務紀錄、回報給交辦的人。
- **數據小鎮網頁**：3D 小鎮看部門數字、老闆待辦、發文月曆、審批中心、回報牆，加上知識庫管理後台。

## 開始

1. 在 GitHub 按 **Use this template › Create a new repository**，選 **Private**。
2. 把新的 repo clone 到自己電腦，用終端機進到資料夾，打 `claude` 開啟 Claude Code。
3. 跟它說：「照 CLAUDE.md 幫我建數據小鎮」。

它會先檢查環境，列出步驟，遇到要你自己動手的地方（註冊、輸入金鑰、授權）會停下來說明。

## 你需要準備的帳號

Supabase、OpenAI（API）、Bunny.net、Google 帳號（Google Cloud）、Vercel、GitHub。社群發文要 Zernio（可以最後再做）。Grok Bot 要 xAI API。

## 安全

- 金鑰只存在你電腦的 `.secrets/`（不進 git），用 `npm run set-secret` 輸入時畫面不顯示，再送到 Supabase 的 Edge Function Secrets。
- 網頁只用 Supabase 的公開金鑰；所有資料表都開 RLS。
- 發文、回留言、回私訊都要老闆在小鎮按「核准」才會送出；Zernio 預設是試跑模式。
- AI 的通行碼分 read／write／admin，管理後台要兩步驟驗證。

## 資料夾

| 位置 | 內容 |
|---|---|
| `CLAUDE.md` | 給 Claude Code 的施工手冊（9 個部分） |
| `supabase/migrations/` | 9 個 SQL：知識庫、向量和存檔、小鎮、管理後台、排程、知識圖譜和回報、安全修正、外部整合登入授權 |
| `supabase/functions/` | `knowledge-mcp`（知識庫 MCP）、`kb-admin`（管理後台）、`archive-worker`（補存檔）、`social-send`、`social-sync` |
| `web/` | 小鎮網頁和管理後台（Vite＋three.js，部署到 Vercel） |
| `scripts/` | 環境檢查、輸入金鑰、產生通行碼、Google 授權、匯出給 graphify |
| `templates/` | 學員 Claude Code 規矩、Grok Bot 設定說明、進度檔 |
| `tests/` | 本機檢查（SQL 權限、知識庫 MCP、管理後台、社群流程） |
| `docs/` | 疑難排解、這個範本檢查過哪些 |

## 開發者：本機檢查

需要 Node.js 22.18 以上和一個本機 PostgreSQL 16（有 pgvector）。

```
npm install
npm run typecheck
PGHOST=... PGPORT=... PGUSER=... npm run test:sql
PGHOST=... PGPORT=... PGUSER=... npm test
cd web && npm install && npm run build
```
