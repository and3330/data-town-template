# Grok Bot 接中央知識庫

Grok Bot 和 Claude Code 用**同一個中央知識庫、同一套規矩**。這份說明怎麼把你用 xAI API 做的 Grok Bot 接上去。

## 1. 準備通行碼（只給 read＋write）

1. 在數據小鎮資料夾的終端機跑 `npm run make-token -- grok-bot-<電腦> --copy`（一個 Bot、一台機器一組，不要共用）。通行碼會複製到剪貼簿，畫面只印指紋。名稱用 `grok` 開頭，寫入紀錄才會自動標成 Grok Bot。
2. 請 Claude Code 用 `register_token` 登記那個指紋（先核對前 8 碼）。不用寫 SQL，也不用等管理後台。

管理後台（小鎮「中央知識庫大樓」）裝好之後，也可以改用「發新通行碼」或「幫 AI 申請通行碼」。

write 可以寫卡片、存草稿、提待辦，**不能核准、不能發送**。不要給 Grok Bot admin。

## 2. 在 Grok Bot 的介面上加知識庫

打開 Grok Bot 的 MCP 設定（新增 MCP 伺服器／連接器），填四格：

| 欄位 | 填入 |
|---|---|
| 名稱 | `knowledge` |
| 網址 | `https://<Project ID>.supabase.co/functions/v1/knowledge-mcp` |
| 傳輸方式 | Streamable HTTP |
| 驗證（Authorization） | `Bearer <通行碼>`（Bearer 後面有一個空格） |

- 通行碼只貼在驗證那一格，不要貼進對話、文件或截圖。
- 介面有地方加自訂標頭的話，加 `X-KB-Client: grok`。沒有也沒關係：通行碼名稱是 `grok` 開頭，伺服器會自動記成 Grok Bot。
- 介面是貼 JSON 設定的話，用這個格式：

```json
{
  "mcpServers": {
    "knowledge": {
      "type": "http",
      "url": "https://<Project ID>.supabase.co/functions/v1/knowledge-mcp",
      "headers": { "Authorization": "Bearer <通行碼>", "X-KB-Client": "grok" }
    }
  }
}
```

存好之後開一個新對話，Grok Bot 才看得到知識庫的工具。

### 進階：自己寫程式呼叫 xAI API

xAI 的 Responses API 支援遠端 MCP 工具（Streamable HTTP）。在呼叫 `https://api.x.ai/v1/responses` 時，`tools` 加上：

```json
{
  "type": "mcp",
  "server_url": "https://<Project ID>.supabase.co/functions/v1/knowledge-mcp",
  "server_label": "knowledge",
  "server_description": "公司中央知識庫：先查再做，做完寫回並記任務紀錄",
  "headers": { "Authorization": "Bearer <從環境變數 KB_TOKEN 讀進來>", "X-KB-Client": "grok" }
}
```

- 通行碼從環境變數讀，不要寫死在程式裡。
- 欄位名稱以 xAI 官方文件為準（docs.x.ai › Tools › Remote MCP）；用 xAI 原生 SDK 時 `headers` 叫 `extra_headers`。
- 想限制 Grok 能用的工具，可以加 `allowed_tools`。管理後台也可以對這把通行碼設「禁用工具」。

## 3. 系統指示（貼進 Grok Bot 的 system prompt）

```
你可以使用「knowledge」中央知識庫。所有工作照三步：
1. 先查：動手前用 search_resources 或 semantic_search 找相關卡片，再用 get_graph 看關聯。
2. 看懂再做：照查到的 SOP 和決定做；查不到就說查不到，不要編。
3. 寫回＋回報：產出用 register_resource 寫成卡片，relations 至少接一條（關聯種類用 list_relation_types）；
   每件事做完用 log_task 記一筆（assigned_by 交辦的人、status done/partial/blocked/failed、not_done 沒做完的、entry_slugs 相關卡片）；
   然後在對話裡回報給交辦的人。只寫回知識庫不算回報完成。
雲端硬碟備份：寫卡的回覆如果說「還沒備份」，而且你有 Google 雲端硬碟連接器，就用 drive_backup_pending 拿內容、存到「中央知識庫」資料夾、再呼叫 drive_backup_done；你沒有雲端硬碟連接器就跟交辦的人說一聲，不要當作備份過。
只寫確認過的事：推測的卡片 status 設 unverified，過時的設 outdated，不要刪卡。跟專案有關就更新那張 project: 卡的進度。
知識庫連不上或權限不夠，要直接說，不要當作查過。
不要把金鑰、密碼、客戶個資寫進知識庫（機密卡片標 restricted，只寫在哪裡）。發文和回覆只能存草稿或送審，由老闆核准；外部整合的工具也不能拿來繞過核准。
```

## 4. 測試

請 Grok Bot：
1. 「查知識庫裡有哪些部門」→ 要回 4 個部門。
2. 「寫一張 note:grok-hello（部門 general），內容是 Grok Bot 已接上知識庫」→ 回覆要有向量的結果；雲端硬碟顯示「還沒備份」是正常的，照系統指示處理（還沒接關聯會有提醒，第 6 部分會補）。
3. 「記一筆任務紀錄，交辦的人是我，狀態 done」。

然後請 Claude Code 跑 `search_resources`（找 grok-hello），確認看得到。小鎮「布告欄｜回報牆」會出現 Grok Bot 的回報。

## 連不上的時候

| 狀況 | 先看這裡 |
|---|---|
| 401 | 驗證那格要是 `Bearer <通行碼>`，Bearer 後面一個空格、前後沒有多的空白或引號；通行碼有沒有用 `register_token` 登記過 |
| 看不到工具 | 存好設定後要開新對話；通行碼要有 read（查）和 write（寫） |
| 介面只收 SSE、不收 Streamable HTTP | 這個知識庫只支援 Streamable HTTP；請換成支援的版本，或改用上面「進階」的寫法 |
| 寫入紀錄的來源不是 grok | 通行碼名稱沒有用 `grok` 開頭，而且介面沒帶 `X-KB-Client`；重發一組 `grok-` 開頭的 |
