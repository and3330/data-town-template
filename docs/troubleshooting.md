# 疑難排解

| 狀況 | 先看這裡 |
|---|---|
| `npm run check-env` 有 ✗ | 照每行後面的提示做；金鑰用 `npm run set-secret -- 名稱` 重新輸入 |
| `supabase db push` 說找不到專案 | 先 `npx supabase login`、再 `npx supabase link --project-ref <Project ID>` |
| 部署 function 要 Docker | 指令後面加 `--use-api` |
| 知識庫回 401 | 通行碼沒登記、被停用，或 Claude Code 的 header 不對；管理後台「通行碼」看最後使用時間 |
| 工具清單少了某些工具 | 這把通行碼的權限（scopes）或「禁用工具」擋掉了 |
| 向量顯示「稍後補算」 | OpenAI 金鑰沒設或額度用完；修好後排程每 10 分鐘會自動補 |
| 雲端硬碟顯示「稍後補存」 | `archive_status` 看 `drive_error`。`invalid_grant` 多半是 Google OAuth 還在「測試版」（7 天失效），改成正式版後重跑 `npm run google-auth` 並再送一次 secrets |
| 雲端硬碟看不到資料夾 | 用 google-auth 授權的那個 Google 帳號登入看；`drive.file` 只看得到這個程式建的檔案 |
| Bunny 上傳 401 | `BUNNY_STORAGE_KEY` 要用 Storage Zone › FTP & API Access 的 Password，不是帳號 API key；主區域不在德國要設 `BUNNY_STORAGE_HOST` |
| 小鎮登入信收不到 | Supabase › Authentication › Users 先邀請這個 Email；Site URL 要是 Vercel 網址 |
| 登入後每棟都說「只有老闆能進」 | `dashboard_allowlist` 沒有這個 user id，或 role 不是 owner |
| 管理後台說沒有權限 | 要在 `knowledge.panel_admins`，而且完成兩步驟驗證 |
| 小鎮看不到部門大樓 | Vercel 的 `KNOWLEDGE_MCP_URL`、`TOWN_VIEWER_TOKEN` 沒設，或那把通行碼沒登記 |
| 排程沒跑 | SQL 跑 `select * from cron.job;` 看有沒有 `town-social-sync`、`town-archive-worker`；沒有就重跑 `setup_schedules` |
| Zernio 核准後說「試跑」 | 正常，預設不會真的發；確認流程沒問題後才把 `ZERNIO_DRY_RUN` 設成 0 |
