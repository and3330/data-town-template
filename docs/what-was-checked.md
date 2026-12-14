# 這個範本檢查過哪些、還沒實際跑過哪些

## 本機檢查過（2026-12-14）

- **SQL**：7 個 migration 在本機 PostgreSQL 16＋pgvector 連跑兩次都成功（可重複執行）。權限檢查：老闆、員工、不在名單的帳號、沒登入四種身分該看到和不該看到的都對；知識圖譜的關聯種類、自我關聯、刪卡連帶刪關聯、限閱卡不出現在圖譜、回報牆只有老闆看得到。
- **知識庫 MCP、管理後台、社群流程**：20 項自動測試全過。外部服務（OpenAI、Google 雲端硬碟、Bunny、Zernio、外部 MCP）用模擬的回應測：卡片寫入後有算向量、有存成雲端硬碟 markdown（含關聯）、Bunny 檔名和不覆蓋、通行碼權限、只有老闆能核准、同時按兩次核准只送一次、失敗會重試、外部整合金鑰不外流。
- **TypeScript 型別檢查**（tsc）通過。
- **小鎮網頁** `vite build` 成功。
- 範本裡沒有任何金鑰、公司網址或真實資料。

## 還沒實際跑過（要等學員照 CLAUDE.md 做的時候才會知道）

- 真的建一個 Supabase 專案跑 `db push`、部署 Edge Function（本機沒有 Deno，Edge Function 只做了 TypeScript 檢查，沒有用 Deno 編譯）。
- 真的呼叫 OpenAI、Google 雲端硬碟、Bunny、Zernio。
- Vercel 部署、Supabase 登入信和兩步驟驗證的實際畫面。
- Zernio 標了 `VERIFY` 的路徑和欄位：要對照官方文件改（第 8 部分），所以預設試跑。
- Grok Bot 的 xAI Remote MCP 設定欄位（照 xAI 文件寫的，沒有實際接過）。
- graphify 實際產圖。
