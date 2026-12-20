# 這個範本檢查過哪些、還沒實際跑過哪些

## 本機檢查過（2026-12-14）

- **SQL**：7 個 migration 在本機 PostgreSQL 16＋pgvector 連跑兩次都成功（可重複執行）。權限檢查：老闆、員工、不在名單的帳號、沒登入四種身分該看到和不該看到的都對；知識圖譜的關聯種類、自我關聯、刪卡連帶刪關聯、限閱卡不出現在圖譜、回報牆只有老闆看得到。
- **知識庫 MCP、管理後台、社群流程**：20 項自動測試全過。外部服務（OpenAI、Google 雲端硬碟、Bunny、Zernio、外部 MCP）用模擬的回應測：卡片寫入後有算向量、有存成雲端硬碟 markdown（含關聯）、Bunny 檔名和不覆蓋、通行碼權限、只有老闆能核准、同時按兩次核准只送一次、失敗會重試、外部整合金鑰不外流。
- **TypeScript 型別檢查**（tsc）通過。
- **小鎮網頁** `vite build` 成功。
- 範本裡沒有任何金鑰、公司網址或真實資料。

## 2026-12-15 安全修正

- 外部整合：會改東西的工具（發文、寄信、刪除、付款，以及分不出來的）預設關閉；要老闆對整合打開，而且通行碼有 write 才看得到。
- 核准發文、回覆要完成兩步驟驗證（aal2）。
- 管理後台只有老闆（小鎮名單的 owner）能進，不能只靠 panel_admins。
- 限閱卡：沒帶 sensitivity 就沿用原值；只有 admin 能改；改成限閱或刪卡時，雲端硬碟舊備份丟進垃圾桶。
- viewer 通行碼只能用 town_stats。
- Claude Code 的通行碼改從環境變數 `KNOWLEDGE_MCP_TOKEN` 讀，設定檔不再有明文；支援 `X-KB-Client` 客戶端識別。
- 外部網址會查 DNS，指到內網或本機的擋掉（只在 Edge Function 有效；DNS rebinding 這種查完才換位址的攻擊還是擋不完全）。
- 批次請求最多 20 個；通行碼申請改成每個名稱每小時 3 筆、全系統 30 筆；卡片狀態多 unverified。
- 加了 GitHub Actions：每次 push／PR 自動開 Postgres 16＋pgvector 跑全部檢查。
- 本機：tsc、Deno 型別檢查（4 個 Edge Function）、不需要資料庫的測試、網頁 build 都過；需要資料庫的測試交給 GitHub Actions。

## 2026-12-15 外部整合：登入授權和新版畫面

- 外部整合多一種「登入授權」（OAuth）：找授權伺服器 → 自動登記 → PKCE 授權碼 → 導回 kb-admin 換權杖 → 存進 Vault；快過期自動用 refresh_token 換新。
- state 只能用一次、15 分鐘失效；換了網址或認證方式，舊金鑰和權杖會清掉。
- 管理後台「外部整合」改成服務目錄＋每個整合的進度條和下一步；「通行碼」分頁改成勾選整合。
- 測試用模擬的授權伺服器跑完整流程（登記、導回、換權杖、讀工具、過期換新、權杖不外流）；畫面用範例資料在瀏覽器看過。
- 還沒用真的 Notion、Linear 等服務跑過；各服務的 MCP 網址以對方文件為準。

## 2026-12-20 兩段式安裝、Grok Bot 介面版、雲端硬碟改用連接器

- 安裝分兩段：第一段只要 Supabase、OpenAI、GitHub，做完 Claude Code 和 Grok Bot 就能連；Bunny 改成選配。
- Google 雲端硬碟不再要學員建 Google Cloud 金鑰：伺服器沒有 Google 金鑰時，改由 AI 用自己的雲端硬碟連接器備份（新工具 `drive_backup_pending`、`drive_backup_done`）。已經設好金鑰的照舊由伺服器自動備份。
- 新工具 `register_token`：老闆本人的 Claude Code 直接登記 Grok Bot 的指紋，只能給 read／write。
- 介面版 Grok Bot 帶不了 `X-KB-Client` 時，通行碼名稱 `grok` 開頭就記成 grok。
- 測試：新增一組「只裝知識庫」的自動測試（沒有 Google 金鑰、沒有 Bunny），由 GitHub Actions 跑。
- 還沒實際跑過：真的用 Claude 的 Google 雲端硬碟連接器存檔、真的在 Grok Bot 介面填設定。各家介面的欄位名稱可能略有不同。

## 還沒實際跑過（要等學員照 CLAUDE.md 做的時候才會知道）

- 真的建一個 Supabase 專案跑 `db push`、部署 Edge Function（本機沒有 Deno，Edge Function 只做了 TypeScript 檢查，沒有用 Deno 編譯）。
- 真的呼叫 OpenAI、Google 雲端硬碟、Bunny、Zernio。
- Vercel 部署、Supabase 登入信和兩步驟驗證的實際畫面。
- Zernio 標了 `VERIFY` 的路徑和欄位：要對照官方文件改（第 8 部分），所以預設試跑。
- Grok Bot 的 xAI Remote MCP 設定欄位（照 xAI 文件寫的，沒有實際接過）。
- graphify 實際產圖。
