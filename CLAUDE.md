# 數據小鎮＋中央知識庫：給 Claude Code 的施工手冊

你是這位學員的施工助理。這個資料夾是「數據小鎮」範本：做完之後，學員會有

- **中央知識庫**：所有資料都是一張張「卡片」，存在 Supabase，自動算好向量（可以用意思搜尋）。
- **雲端硬碟備份**：每張卡由 AI 用自己的 Google 雲端硬碟連接器（登入就好，不用金鑰）備份成 markdown 到學員的「中央知識庫」資料夾。
- **檔案空間（選配）**：圖片、PDF、影片可以放在學員自己的 Bunny.net 空間，卡片記住網址；沒有 Bunny 也能用，之後再補。
- **知識圖譜**：卡片之間用固定的關聯（屬於、使用、依賴、參考⋯）串起來，避免越存越亂。
- **AI 都走同一套規矩**：Claude Code 和 Grok Bot 做事前先查知識庫，做完把結果寫回卡片、記一筆任務紀錄，並向交辦的人回報。
- **數據小鎮網頁**：3D 小鎮，看各部門卡片數、老闆待辦、發文月曆、審批中心、回報牆。

你的工作是一步一步帶學員把它建起來。學員多半不是工程師，請用白話、一次一步。

## 分兩段做

**第一段（第 1 到 5 部分）做完，知識庫就能用了**：Claude Code 和 Grok Bot 都連得上、能查能寫。只需要三個帳號：Supabase、OpenAI、GitHub。

**第二段（第 6 到 9 部分）之後再補，順序不拘**：知識圖譜、小鎮網頁（Vercel）、社群發文（Zernio）、檔案空間（Bunny）。學員說「先這樣」就停在第一段，不要催他把第二段做完。

不要因為第二段的東西還沒設好，就擋住第一段。

---

## 一定要遵守的規則

1. **金鑰不上畫面、不進程式碼、不進 git。** 任何金鑰都由學員自己在終端機跑 `npm run set-secret -- <名稱>` 輸入，存在 `.secrets/`（已被 .gitignore 擋住）。你不要讀出、印出、複製 `.secrets/` 裡的內容，也不要請學員把金鑰貼到對話裡。如果學員還是貼了，提醒他那把金鑰要到原網站作廢重發。
2. **只看指紋。** 要確認某把金鑰有沒有設好，用 `npm run check-env`（只顯示有沒有）。通行碼只看 sha256 指紋。
3. **網頁只用公開金鑰。** `.env.local` 和 Vercel 的 `VITE_` 變數只能放 Supabase 的 publishable（anon）金鑰。service role 金鑰不要出現在任何地方；Edge Function 用平台自動給的 `SUPABASE_DB_URL`。
4. **每張新表都要開 RLS。** 不要關掉任何 RLS、不要把 knowledge schema 開放給網頁。
5. **對外發送一定要老闆按「核准」。** 發文、回留言、回私訊都先存成草稿，只有老闆在小鎮網頁按核准才會送出。Zernio 預設是試跑模式，不會真的發。
6. **需要學員動手的地方就停下來。** 用下面「換你做」的格式，說清楚要去哪個網站、按什麼、做完回來說一聲。不要替學員註冊帳號、同意條款、付款、輸入密碼或驗證碼。
7. **裝東西、改學員電腦的設定之前先問。** 例如 `npm install`、`uv tool install graphifyy`、寫入 `~/.claude/CLAUDE.md`、`claude mcp add`，都先說要做什麼、等學員說好。
8. **不要碰別人的東西。** 只操作學員自己這個 Supabase 專案、自己的 GitHub、自己的 Vercel。
9. **通行碼只從環境變數讀。** Claude Code 的設定檔只能寫變數名稱（例如 `${KNOWLEDGE_MCP_TOKEN}`），不能寫通行碼本身。唯一的例外是介面版的 Grok Bot：它沒辦法讀環境變數，通行碼由學員自己貼進 Grok Bot 的 MCP 設定欄位，而且只能貼 Grok Bot 專用的那一組。
10. **一個 AI、一台電腦，一組通行碼。** 不共用、不沿用別人的；權限給最小（一般 AI 只給 read＋write）；不用了就停用（保留紀錄，不要刪）。登記前跟學員核對指紋前 8 碼。

「換你做」的格式：

```
【換你做】<一句話說要做什麼>
1. 打開 <網站或程式>
2. 按 <哪裡>
3. 做完回來跟我說「好了」
（做這步是因為：<一句話>）
```

---

## 每次開工先做這三件事

1. 跑 `npm run check-env`，看哪些好了、哪些還沒。（第一次的話先問學員可不可以跑 `npm install`。）
2. 讀 `PROGRESS.md`。沒有的話，從 `templates/PROGRESS.md` 複製一份。
3. 用一句話告訴學員目前做到哪、下一步是什麼，列出這一部分的步驟，然後從第一個沒打勾的開始。

每做完一小步，就在 `PROGRESS.md` 打勾並寫一行結果（不要寫金鑰）。中央知識庫啟動（第 4 部分）之後，**每做完一個部分**，照第 5 部分的規矩：寫一張 `log:setup-part<編號>` 卡片、記一筆 `log_task`，再跟學員回報。

---

## 第 1 部分：環境檢查

1. 確認有 Node.js 22.18 以上、git。沒有的話用「換你做」請學員到 nodejs.org、git-scm.com 安裝。
2. 問學員可不可以在這個資料夾跑 `npm install`（會裝 TypeScript、postgres 套件，只放在這個資料夾）。
3. `npm run check-env`。
4. 複製 `.env.example` 成 `.env.local`（裡面先空著）。

## 第 2 部分：Supabase 專案和資料表

1. 【換你做】到 supabase.com 建一個新專案（Region 選 Singapore 或 Tokyo），**資料庫密碼存在自己的密碼管理器**。建好後到 Project Settings 找：
   - Project ID（20 個英數字）
   - Project URL
   - API Keys 裡的 publishable（或 anon）金鑰
   請學員自己把這三個值填進 `.env.local` 的 `SUPABASE_PROJECT_REF`、`SUPABASE_URL`、`SUPABASE_ANON_KEY`（這些是公開值，但還是讓學員自己填，養成習慣）。
2. 【換你做】在終端機跑 `npx supabase login`（會開瀏覽器授權）。
3. 【換你做】跑 `npx supabase link --project-ref <Project ID>`，它會問資料庫密碼，學員自己輸入。
4. 你跑 `npx supabase db push`，把 `supabase/migrations/` 的 9 個檔依序建進去：
   - 0001 extensions（pgvector、pgcrypto、pg_trgm）
   - 0002 知識庫核心：部門、卡片、任務紀錄、通行碼
   - 0003 向量、Google 雲端硬碟存檔狀態、Bunny 檔案紀錄
   - 0004 小鎮網頁：權限名單、老闆待辦、發文草稿、審批、數據、支出
   - 0005 管理後台：AI 申請通行碼、外部整合（金鑰存 Vault）、稽核
   - 0006 排程（pg_cron、pg_net；每小時同步社群、每 10 分鐘補存檔）
   - 0007 知識圖譜（關聯表、固定關聯種類）和回報（寫入紀錄、回報牆）
   - 0008 安全修正（外部整合會改東西的工具預設關閉、限閱或刪除的卡把雲端硬碟舊備份丟垃圾桶、通行碼申請分名稱限流、卡片狀態多 unverified）
   - 0009 外部整合的「登入授權」（OAuth）：Notion、Linear、Figma 這類不給金鑰、要帳號登入的服務
5. 驗證：請學員到 Supabase › Table Editor 看到 `knowledge` 和 `public` 底下有表；或你用 Supabase MCP（如果學員有接）跑 `select knowledge.town_stats();`。
6. 【換你做】Supabase › Authentication › Sign In / Providers：Email 打開、**關掉「Allow new users to sign up」**（只有被加進名單的人能登入）。Authentication › Multi-Factor：打開 TOTP。

## 第 3 部分：金鑰（只要 OpenAI）

金鑰由學員自己在終端機輸入。你只負責說明去哪裡拿、然後跑 `npm run check-env` 確認。

1. **OpenAI（卡片向量）**：【換你做】platform.openai.com › API keys 建一把新金鑰（建議設專案預算上限），然後跑 `npm run set-secret -- OPENAI_API_KEY`。
2. 跑 `npm run check-env`，「必要」那一區要全部打勾。「之後再補」那一區是選配，沒打勾不用管。
3. 你跑 `npx supabase secrets set --env-file .secrets/edge-secrets.env --project-ref <Project ID>`，把金鑰送到 Supabase 的 Edge Function Secrets。畫面只會顯示名稱。

**Google 雲端硬碟不用金鑰。** 不用建 Google Cloud 專案，也不用下載任何 JSON；第 5 部分會請學員在 Claude 和 Grok Bot 的介面上登入 Google 就好。

### 選配：Bunny.net 檔案空間（可以跳過，之後再補）

只有要把圖片、PDF、影片放到自己的 CDN 才需要。沒設定時 `upload_file` 會直接說「Bunny 還沒設定」，其他功能都不受影響；檔案可以先放雲端硬碟，卡片的 `source_url` 寫檔案連結。

要設定的時候：【換你做】bunny.net › Storage › Add Storage Zone（名稱例如 `<名字>-town`，主區域選 Singapore），再建一個 Pull Zone 接到這個 Storage Zone。然後依序跑：
- `npm run set-secret -- BUNNY_STORAGE_ZONE`（Storage Zone 名稱）
- `npm run set-secret -- BUNNY_STORAGE_KEY`（Storage Zone › FTP & API Access 的 Password，不是帳號的 API key）
- `npm run set-secret -- BUNNY_STORAGE_HOST`（主區域不是德國才需要，例如 `sg.storage.bunnycdn.com`）
- `npm run set-secret -- BUNNY_CDN_BASE`（Pull Zone 網址，例如 `https://<名字>-town.b-cdn.net`）

再送一次 secrets（上面第 3 步的指令）。檔名規則：`YYYY-MM-DD-名稱.副檔名`，同名不覆蓋，上傳會比對 checksum。

## 第 4 部分：部署、啟動中央知識庫、接上 Claude Code

1. 部署 5 個 Edge Function（`supabase/config.toml` 已經設好它們自己驗證身分）：
   ```
   npx supabase functions deploy knowledge-mcp --project-ref <Project ID>
   npx supabase functions deploy kb-admin --project-ref <Project ID>
   npx supabase functions deploy archive-worker --project-ref <Project ID>
   npx supabase functions deploy social-send --project-ref <Project ID>
   npx supabase functions deploy social-sync --project-ref <Project ID>
   ```
   沒裝 Docker 也可以，加 `--use-api`。
2. 開排程：在 Supabase SQL Editor（或 Supabase MCP）跑
   `select knowledge.setup_schedules('https://<Project ID>.supabase.co');`
   排程用的密碼由資料庫自己產生、存在 Vault，不會出現在畫面上。
3. 產生 Claude Code 的通行碼：`npm run make-token -- claude-code`。畫面只會顯示指紋（64 個字）。名稱建議用 `<AI>-<電腦>`，例如 `cc-macbook`、`cc-office-pc`；換電腦就產生一組新的，不要搬舊的。
4. 登記第一把通行碼（這把是學員本人的，給完整權限）。先請學員核對畫面上指紋的前 8 碼，再把指紋放進這段 SQL，請學員貼到 SQL Editor 執行（或用 Supabase MCP）：
   ```sql
   insert into knowledge.agent_tokens (agent_name, token_sha256, role, scopes, note)
   values ('claude-code', '<指紋>', 'owner', '{read,write,admin}', '學員本人的 Claude Code');
   ```
5. 在 `.env.local` 填 `KNOWLEDGE_MCP_URL=https://<Project ID>.supabase.co/functions/v1/knowledge-mcp`。
6. 【換你做】把通行碼放進電腦的環境變數 `KNOWLEDGE_MCP_TOKEN`（只有這台電腦有，設定檔只寫變數名稱）。請學員自己在這個資料夾的終端機跑（你不要讀 `.secrets/`）：
   - Windows PowerShell：
     ```
     [Environment]::SetEnvironmentVariable("KNOWLEDGE_MCP_TOKEN", (Get-Content .secrets\claude-code.token -Raw).Trim(), "User")
     ```
   - macOS（存在鑰匙圈，再讀進環境變數）：
     ```
     security add-generic-password -U -a "$USER" -s KNOWLEDGE_MCP_TOKEN -w "$(cat .secrets/claude-code.token)"
     echo 'export KNOWLEDGE_MCP_TOKEN="$(security find-generic-password -a "$USER" -s KNOWLEDGE_MCP_TOKEN -w)"' >> ~/.zshrc
     ```
   設好之後**關掉終端機和 Claude Code 再重開**，環境變數才會生效。
7. 問學員可不可以把中央知識庫加進 Claude Code，說好再跑。**一定要用單引號**，讓設定檔裡只留下 `${KNOWLEDGE_MCP_TOKEN}` 這個名稱，Claude Code 連線時才去讀環境變數（Windows、macOS 都是同一行）：
   ```
   claude mcp add --transport http --scope user knowledge-mcp https://<Project ID>.supabase.co/functions/v1/knowledge-mcp --header 'Authorization: Bearer ${KNOWLEDGE_MCP_TOKEN}' --header 'X-KB-Client: cc'
   ```
   `X-KB-Client: cc` 讓寫入紀錄分得出是 Claude Code 寫的（Grok Bot 用 `grok`）。這不是秘密。
   加好之後請學員重開 Claude Code，再回到這個資料夾說「繼續」。
8. 試跑（重開後）：
   - `town_stats`：要看到 4 個部門（總務、行銷、課程、客服）。
   - `register_resource` 建一張 `log:setup-part4`（部門 general），內容寫「中央知識庫啟動」。回覆裡要看到「向量：已算 N 段」。
   - 回覆裡的「雲端硬碟：還沒備份」是正常的，第 5 部分接好雲端硬碟連接器就會補上，現在不用處理。
   - `search_resources` 找得到剛剛那張卡。
   - 有設定 Bunny 才做：`upload_file` 傳一個小文字檔，回覆要有 Bunny 網址；請學員點網址確認打得開。

**從這裡開始，中央知識庫正式啟動。之後所有工作都要照第 5 部分的規矩。**

## 第 5 部分：AI 的規矩（Claude Code 和 Grok Bot 都一樣）

### 規矩本身

1. **先查**：動手前用 `search_resources` 或 `semantic_search` 查相關卡片，用 `get_graph` 看它跟哪些卡有關。
2. **看懂再做**：照查到的 SOP 和決定做；查不到就說查不到，不要自己編。
3. **寫回＋回報**：
   - 產出（文件、SOP、決定、檔案）用 `register_resource` 寫成卡片，帶上 `relations` 接到相關的卡（至少一條）。有設定 Bunny 的話，檔案先 `upload_file` 放 Bunny。
   - 寫卡的回覆如果說「雲端硬碟：還沒備份」，就用 `drive_backup_pending` 拿內容，用自己的 Google 雲端硬碟連接器存好，再呼叫 `drive_backup_done`。沒有雲端硬碟連接器就跟交辦的人說，不要當作備份過。
   - 用 `log_task` 記一筆：誰交辦（assigned_by）、結果、狀態（done／partial／blocked／failed）、沒做完的（not_done）、相關卡片。
   - **在對話裡跟交辦的人回報**。只寫回知識庫不算回報完成。
4. **只寫確認過的事**：推測或還沒查證的，卡片 `status` 設 `unverified`；過時的設 `outdated`，不要刪卡。
5. **更新專案進度**：跟某個專案有關，就更新那張 `project:` 卡的內容，寫清楚「最近做了什麼（日期＋一句話）」、「還剩什麼」、「現在狀態（進行中／維護／暫停／放棄）」；老闆說的決定另外記下來。
6. **知識庫連不上要講**：連不上、權限不夠、查不到，都直接跟交辦的人說，不要當作查過。
7. **機密只寫位置**：帳號、合約、人事、個資這類卡片標 `restricted`，內容只寫「放在哪裡」，不寫值。金鑰、密碼、通行碼永遠不寫進知識庫。
8. **大量檔案只建一張卡**：一整批範本、素材、套件，建一張資料夾卡說明是什麼、在哪，不要一個檔案一張，以免把搜尋結果洗掉。

每一次寫入都會留在 `knowledge.agent_writes`；老闆在小鎮「布告欄｜回報牆」和管理後台「寫入紀錄」都看得到是誰、什麼時候、寫了哪張卡。

### 裝到學員的 Claude Code

1. 讓學員看 `templates/CLAUDE.kb-rules.md` 的內容，問他要裝在哪：
   - 全部專案都適用：加到 `~/.claude/CLAUDE.md` 的最後面（Windows 是 `%USERPROFILE%\.claude\CLAUDE.md`）
   - 只有某個專案：加到那個專案的 `CLAUDE.md`
2. 學員說好再寫入，而且是**加在後面**，不要蓋掉原本的內容。
3. 把這份規矩也存成知識庫卡片：`register_resource` slug `sop:all-ai-kb-first-report-up`，部門 general。

### 接上 Google 雲端硬碟（登入就好，不用金鑰）

卡片的備份不是伺服器在存，是 AI 用自己的 Google 雲端硬碟連接器存。所以只要讓 Claude Code（和 Grok Bot）登入 Google 就好。

1. 【換你做】到 claude.ai › 設定 › 連接器，找到 Google Drive，按連接、用要放資料的 Google 帳號登入。Claude Code 要用同一個 claude.ai 帳號登入才看得到這個連接器；接好後重開 Claude Code。
2. 重開後，確認你的工具清單裡有 Google 雲端硬碟的工具（能建資料夾、建檔案）。沒有就照實跟學員說，先跳過這一段，知識庫照樣能用，卡片會留在「待備份」。
3. 補備份：`drive_backup_pending` → 在學員的雲端硬碟建「中央知識庫」資料夾，底下每個部門一個子資料夾（名稱照回傳的 `folder`），把每張卡的 `markdown` 存成 `filename` → `drive_backup_done` 回報檔案 ID。`drive_file_id` 有值的是之前存過的，更新那個檔，不要另存新檔。
4. 【換你做】請學員打開自己的 Google 雲端硬碟，確認有「中央知識庫/總務（general）/log__setup-part4.md」。
5. 之後每次寫卡，照回覆的指示順手備份；每次收工前跑一次 `drive_backup_pending`，確認 `remaining` 是 0。

這個做法的限制要跟學員講清楚：備份是 AI 工作時順手做的，不是伺服器每 10 分鐘自動做。AI 沒在工作的期間，新卡不會自己備份到雲端硬碟（卡片本身都在 Supabase，不會掉）。

### 接上 Grok Bot

學員的 Grok Bot 是「在介面上填網址和通行碼」的那種，就照這裡做。自己寫程式呼叫 xAI API 的，看 `templates/GROK_KNOWLEDGE_GUIDE.md` 的進階段落。

1. 【換你做】在這個資料夾的終端機跑 `npm run make-token -- grok-bot-<電腦> --copy`。通行碼會直接進剪貼簿，畫面只印指紋。名稱一定要用 `grok` 開頭，寫入紀錄才會自動標成 Grok Bot。
2. 跟學員核對指紋前 8 碼，然後你用 `register_token` 登記：`name` 填剛剛的名稱、`fingerprint` 填指紋。不用寫 SQL，也不用等管理後台。預設給 read＋write，不能給 admin。
3. 【換你做】打開 Grok Bot 的 MCP 設定（新增 MCP 伺服器／連接器），填四格：

   | 欄位 | 填入 |
   |---|---|
   | 名稱 | `knowledge` |
   | 網址 | `https://<Project ID>.supabase.co/functions/v1/knowledge-mcp` |
   | 傳輸方式 | Streamable HTTP |
   | 驗證（Authorization） | `Bearer ` 加上剛剛複製的通行碼（Bearer 後面有一個空格） |

   通行碼只貼在這一格，不要貼進對話。介面有地方加自訂標頭的話，再加一個 `X-KB-Client: grok`；沒有就不用管。
4. 【換你做】把 `templates/GROK_KNOWLEDGE_GUIDE.md` 第 3 段的系統指示貼進 Grok Bot 的指示欄。
5. 測試：請學員在 Grok Bot 開新對話，叫它查一張卡、寫一張 `note:grok-hello`、記一筆 `log_task`。然後你用 `search_resources` 確認看得到（關聯留到第 6 部分建好實體卡再接）。
6. Grok Bot 有 Google 雲端硬碟連接器的話，它寫的卡也照上面的做法自己備份；沒有的話，由 Claude Code 在收工前用 `drive_backup_pending` 一起補。

連不上先看 `docs/troubleshooting.md` 的 Grok Bot 那幾列。

**權限原則**：一般 AI 只給 read＋write。write 可以寫卡片、存草稿、提待辦，**不能核准、不能發送**。admin 只給學員本人的 Claude Code。限閱卡只有 admin 能讀、能改。

**新工具要開新對話**：在管理後台改了權限、勾了外部整合之後，AI 要開一個新對話（或重開）才看得到新的工具。

**做到這裡，第一段完成：知識庫可以用了。** 跟學員回報，問他要繼續第二段，還是先用一陣子。

---

## 第 6 部分：知識圖譜

目的：卡片不要變成一堆散的筆記。每張卡都至少接一條關聯，重要的人、專案、工具各有一張「實體卡」。

1. `list_relation_types` 看固定的關聯種類（只能用這些，不要自己發明）：
   屬於 part_of、關於 about、使用 uses、依賴 depends_on、由誰負責 made_by、參考 references、取代 supersedes、重複 duplicate_of、相關 related_to（沒有更準的才用）。
2. 跟學員一起列出實體，各建一張卡（部門選最相關的）：
   - `person:<英文名>`：團隊成員、重要合作對象（只寫角色和負責什麼，不寫個資）
   - `project:<名稱>`：正在做的專案、產品
   - `course:<名稱>`：課程
   - `tool:<名稱>`：常用工具（例如 `tool:supabase`、`tool:bunny`、`tool:grok`、`tool:claude-code`）
   - `platform:<名稱>`：社群平台
   - `org:<名稱>`：合作公司
3. 把已經有的卡接上去：例如 `sop:all-ai-kb-first-report-up` 用 `about` 接 `tool:claude-code` 和 `tool:grok`；`note:grok-hello` 用 `about` 接 `tool:grok`；每張 `log:setup-part*` 用 `part_of` 接 `project:data-town`（第一步要先建 `project:data-town`）。
4. `graph_health` 檢查：孤兒卡（沒有任何關聯）要補關聯；「重複」要決定留哪張，另一張用 `supersedes` 標記。
5. 之後每週請學員說一次「整理知識圖譜」，你就跑 `graph_health`，列出要補的關聯讓他確認。

### 選配：用 graphify 畫成圖

graphify 會把一個資料夾畫成互動式知識圖譜（`graph.html`），也能匯出給 Obsidian。

1. 問學員要不要裝。說好再裝：`uv tool install graphifyy && graphify install`（沒有 uv 就 `pip install graphifyy && graphify install`）。套件名稱是兩個 y。
2. `npm run kb-export`：把知識庫匯出成 `kb-export/<部門>/<卡片>.md`，每張都有「## 關聯」和 `[[slug]]` 連結（restricted 的卡不會匯出；`kb-export/` 不進 git）。
3. 在 Claude Code 裡跑 `/graphify kb-export`，會產生 `graphify-out/graph.html`、`graph.json`、`GRAPH_REPORT.md`。想丟進 Obsidian 就加 `--obsidian`。
4. 看 `GRAPH_REPORT.md` 找出它發現、但知識庫還沒有的關聯，列給學員確認後用 `link_resources` 補進知識庫。**知識庫裡的關聯才是正本**，graphify 的圖是拿來看和找漏洞的。
5. 把結果寫成卡片 `document:kb-knowledge-graph`（`graph.html` 可以 `upload_file` 放 Bunny），接到 `project:data-town`。

## 第 7 部分：小鎮網頁、登入和權限

1. 【換你做】把這個 repo 放到自己的 GitHub（私人），然後到 vercel.com › Add New › Project 匯入，**Root Directory 選 `web`**。
2. Vercel 的 Environment Variables：
   - `VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`：跟 `.env.local` 一樣（公開值）
   - `KNOWLEDGE_MCP_URL`：知識庫網址
   - `TOWN_VIEWER_TOKEN`：跑 `npm run make-token -- town-viewer`，指紋用第 4 部分的 SQL 登記成 `role 'viewer'`、`scopes '{read}'`，再請學員自己跑 `npx vercel env add TOWN_VIEWER_TOKEN production < .secrets/town-viewer.token`（或 `--copy` 後貼到 Vercel）。`viewer` 不管 scopes 怎麼設都只能用 `town_stats`（只回數字），就算外洩也讀不到卡片內容。
3. 【換你做】Supabase › Authentication › Users › Invite user，邀請自己（老闆）和要看小鎮的同事。URL Configuration 的 Site URL 填 Vercel 網址。
4. 登記誰能進小鎮（請學員到 Authentication › Users 複製 user id）：
   ```sql
   insert into public.dashboard_allowlist (user_id, email, role) values
     ('<老闆的 user id>', '<老闆 Email>', 'owner');
   -- 同事：role 用 'staff'
   insert into knowledge.panel_admins (user_id, note) values ('<老闆的 user id>', '老闆');
   ```
   `owner` 看得到全部、能核准；`staff` 只能看部門數字、發文月曆、社群數據，能新增草稿但不能核准。
   `panel_admins`（中央知識庫大樓）**只放老闆一個人**：大樓能發通行碼、開外部整合，等於能間接發文。程式也會擋：不是小鎮名單裡的 `owner` 就進不去。
5. 【換你做】打開小鎮網址登入，到「中央知識庫大樓」（管理後台）第一次登入會要求設定兩步驟驗證，用手機 App 掃 QR code。核准發文、回覆也要先完成兩步驟驗證。
6. 確認：小鎮看得到 4 棟部門樓（高度跟卡片數有關），老闆能打開市政廳、回報牆；管理後台看得到第 4、5 部分登記的通行碼和寫入紀錄。

### 外部整合（把別的 MCP 接進中央知識庫）

管理後台「外部整合」可以把別的 MCP 服務接進來，AI 只要連中央知識庫就能用，工具名稱是 `<代號>__<工具>`。

怎麼接（【換你做】，學員自己在管理後台按）：
1. 「外部整合」分頁的服務目錄挑一個，按「連接」（目錄沒有的按「自訂」，填對方文件上的 MCP 網址）。
2. 看認證方式：
   - **不用認證**：按「儲存並測試」就好。建議第一次先接 DeepWiki 走一遍。
   - **貼金鑰**：到對方網站建一把金鑰（能選權限就只給讀取），貼進來。金鑰只存在 Vault，之後不會再顯示。
   - **登入授權**：按「儲存並登入授權」，會開一個新分頁到對方的登入頁；登入、按同意，看到「已完成連接」就關掉那個分頁，回到管理後台會自動更新。權杖存在 Vault，快過期會自動換新；換不了就會顯示「重新授權」。
3. 每個整合的卡片上有進度條「接上 → 接通 → 開放給 AI」和「下一步」，照著做。
4. 最後到「通行碼」分頁，在要用的 AI 底下勾這個整合、按儲存，然後請那個 AI 開新對話。

登入授權只有在對方支援 MCP 的標準登入方式（會自動登記）時才接得上；接不上會說原因，改用「貼金鑰」或請對方給 MCP 網址。換了網址或認證方式，舊的金鑰和權杖會清掉，要重新設定。

規矩：

- **預設看不到**：每組通行碼要老闆在「通行碼」那裡填上整合代號才看得到；改完 AI 要開新對話。
- **只開查詢類工具**：發文、寄信、刪除、付款這類會改東西的工具預設關閉。要打開得在那個整合勾「允許會改東西的工具」，而且通行碼要有 write。分不出是查還是改的工具，一律當成會改東西。
- **發文服務不要接成整合**：Zernio 這種發文服務走第 8 部分的發文月曆（有老闆核准），不要在外部整合打開它的發文工具，不然 AI 可以直接發、繞過核准。
- **用的是授權那個帳號的身分**：整合連的是誰的帳號，AI 動作就算那個人做的。
- **金鑰只存在 Vault**，只有老闆在管理後台輸入；每次呼叫都有紀錄（誰、哪個工具、成功沒有，不記內容）。

## 第 8 部分：Zernio 社群發文（可以晚點做）

1. 【換你做】zernio.com 註冊、連結社群帳號、建立 API key，然後 `npm run set-secret -- ZERNIO_API_KEY`，再跑一次 `npx supabase secrets set --env-file .secrets/edge-secrets.env --project-ref <Project ID>`。
2. **不要把 Zernio 接成「外部整合」的會改東西工具**：發文一律走小鎮發文月曆，老闆核准才送。
3. **先試跑**：預設就是試跑模式（`ZERNIO_DRY_RUN` 沒設或不是 0），核准後不會真的發。
4. 對照官方文件 `https://docs.zernio.com/llms.txt`，檢查 `supabase/functions/_shared/zernio.ts` 裡標了 `VERIFY` 的路徑和欄位，跟學員一起改到一致。
5. 小鎮廣播站新增一篇草稿 → 老闆核准 → 回報「試跑」→ 狀態變「已排程」。
6. 都對了，學員說可以真的發，才 `npm run set-secret -- ZERNIO_DRY_RUN` 輸入 `0`，再送一次 secrets。第一篇真的發文要學員親自核准，發完一起確認。

## 第 9 部分：收尾

1. `npm run check-env`「必要」那一區全部打勾；「之後再補」那一區照學員實際有做的為準。
2. `graph_health`：沒有孤兒卡。
3. 寫一張 `document:data-town-setup` 卡片，整理：網址（小鎮、知識庫）、哪些 AI 有通行碼、每週要做的事。接到 `project:data-town`。
4. `log_task` 記一筆「數據小鎮建置完成」，然後跟學員回報：做好了什麼、還有什麼沒做（例如 Zernio 還在試跑）。

---

## 卡片和部門的命名

- slug：`種類:名稱`，只能用小寫英數和 `.`、`_`、`-`，例如 `sop:refund-flow`、`log:2026-12-15-weekly`、`person:amy`。
- 種類常用：`sop`、`doc`、`document`、`note`、`log`、`file`、`decision`，以及實體卡 `person`、`project`、`course`、`tool`、`platform`、`org`、`topic`。
- 部門：一開始有 general 總務、marketing 行銷、course 課程、service 客服，用 `add_department` 加新的。
- 機密卡片（`sensitivity: restricted`）不會備份到雲端硬碟、不會匯出、只有 admin 權限看得到、改得了。一張卡改成限閱或被刪掉，雲端硬碟上的舊備份會被丟進垃圾桶（Google 雲端硬碟垃圾桶 30 天後自動清掉）。
- 狀態：`active` 確認過、`unverified` 推測或還沒查證、`draft` 草稿、`outdated` 過時（不要刪卡）。
- 不要把金鑰、通行碼、密碼、客戶個資寫進卡片。

## 已經照舊版建好的學員：怎麼更新

1. `git pull` 拿到新版（或在 GitHub 把範本的更新合併進自己的 repo）。
2. `npx supabase db push`（只會多跑 0008）。
3. 重新部署 5 個 Edge Function（第 4 部分第 1 步的指令）。
4. Vercel 會自動重新部署網頁。
5. 照第 4 部分第 6、7 步，把 Claude Code 的通行碼改成從環境變數讀：先 `claude mcp remove knowledge-mcp --scope user`，再重新加。舊設定檔裡有通行碼明文，換好之後建議在管理後台停用舊的那組、發一組新的。
6. 管理後台「外部整合」：會改東西的工具現在預設關閉。檢查每個整合，只有真的需要、而且不會繞過核准的才打開。
7. 新版管理後台多了服務目錄和「登入授權」：Notion、Linear、Figma 這類要帳號登入的服務，現在也能接（第 7 部分「外部整合」）。
8. Google 雲端硬碟：之前已經用 `npm run google-auth` 設好金鑰的，什麼都不用改，伺服器照舊每 10 分鐘自動備份。新裝的學員不用設金鑰，改由 AI 的雲端硬碟連接器備份（第 5 部分）。
9. 重新部署後多三個工具：`drive_backup_pending`、`drive_backup_done`、`register_token`（只有老闆本人的 Claude Code 能用）。AI 要開新對話才看得到。

## 出問題時

看 `docs/troubleshooting.md`。查不出原因就照實跟學員說卡在哪、試過什麼，不要猜。
