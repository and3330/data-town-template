# 數據小鎮建置進度

> Claude Code 每做完一步就打勾、寫一行結果。這個檔不放任何金鑰。

# 第一段：做完知識庫就能用

## 第 1 部分：環境檢查
- [ ] Node.js 22.18 以上、git
- [ ] npm install
- [ ] npm run check-env
- [ ] .env.local 建好

## 第 2 部分：Supabase 專案和資料表
- [ ] 建 Supabase 專案，.env.local 填好三個公開值
- [ ] npx supabase login、link
- [ ] npx supabase db push（9 個 migration）
- [ ] Email 登入打開、關閉自己註冊、打開 TOTP

## 第 3 部分：金鑰
- [ ] OpenAI
- [ ] secrets set 送上 Supabase

## 第 4 部分：部署、啟動中央知識庫
- [ ] 部署 5 個 Edge Function
- [ ] setup_schedules
- [ ] claude-code 通行碼產生並登記
- [ ] Claude Code 加上 knowledge-mcp
- [ ] 試跑：town_stats、第一張卡（向量已算）、search_resources 找得到

## 第 5 部分：AI 規矩
- [ ] Claude Code 規矩寫進 CLAUDE.md
- [ ] sop:all-ai-kb-first-report-up 卡片
- [ ] Google 雲端硬碟連接器登入（不用金鑰），第一批卡片備份完成
- [ ] Grok Bot 通行碼（make-token ＋ register_token）
- [ ] Grok Bot 介面填好網址和通行碼
- [ ] Grok Bot 測試（查、寫、回報）

# 第二段：之後再補，順序不拘

## 第 6 部分：知識圖譜
- [ ] 實體卡（人、專案、課程、工具、平台、合作對象）
- [ ] 現有卡片接上關聯
- [ ] graph_health 沒有孤兒卡
- [ ] （選配）graphify

## 第 7 部分：小鎮網頁
- [ ] Vercel 部署（Root Directory: web）
- [ ] 環境變數、town-viewer 通行碼
- [ ] 邀請帳號、dashboard_allowlist、panel_admins
- [ ] 管理後台兩步驟驗證

## 第 8 部分：Zernio（可以晚點）
- [ ] API key
- [ ] 對照官方文件改好 VERIFY
- [ ] 試跑核准一篇
- [ ] 學員同意後關掉試跑

## 選配：Bunny.net 檔案空間
- [ ] Storage Zone、Pull Zone、四個設定值
- [ ] upload_file 試傳

## 第 9 部分：收尾
- [ ] document:data-town-setup
- [ ] 完成回報
