# Grok Bot 接中央知識庫

Grok Bot 和 Claude Code 用**同一個中央知識庫、同一套規矩**。這份說明怎麼把你用 xAI API 做的 Grok Bot 接上去。

## 1. 準備通行碼（只給 read＋write）

二選一：

- 在 Grok Bot 跑的那台電腦或伺服器上跑 `npm run make-token -- grok-bot-<電腦> --copy`（一個 Bot、一台機器一組，不要共用），通行碼會複製到剪貼簿；直接貼到 Grok Bot 存放秘密的地方（例如伺服器的環境變數 `KB_TOKEN`），不要貼進程式碼或聊天。再把畫面上的指紋登記成 `role 'agent'`、`scopes '{read,write}'`（管理後台「通行碼」分頁，或 CLAUDE.md 第 4 部分的 SQL）。
- 或用小鎮「中央知識庫大樓 › 幫 AI 申請通行碼」，老闆在「申請審核」核准，勾 read＋write。

write 可以寫卡片、存草稿、提待辦，**不能核准、不能發送**。不要給 Grok Bot admin。

## 2. 在 xAI API 加上知識庫（Remote MCP）

xAI 的 Responses API 支援遠端 MCP 工具（只支援 Streamable HTTP 和 SSE，我們的知識庫是 Streamable HTTP）。在呼叫 `https://api.x.ai/v1/responses` 時，`tools` 加上：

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
- `X-KB-Client: grok` 讓寫入紀錄分得出是 Grok Bot 寫的（不是秘密）。
- 欄位名稱以 xAI 官方文件為準（docs.x.ai › Tools › Remote MCP）；用 xAI 原生 SDK 時 `headers` 叫 `extra_headers`。
- 想限制 Grok 能用的工具，可以加 `allowed_tools`（例如只給 `search_resources`、`semantic_search`、`get_graph`、`register_resource`、`log_task`、`link_resources`）。管理後台也可以對這把通行碼設「禁用工具」。

## 3. 系統指示（貼進 Grok Bot 的 system prompt）

```
你可以使用「knowledge」中央知識庫。所有工作照三步：
1. 先查：動手前用 search_resources 或 semantic_search 找相關卡片，再用 get_graph 看關聯。
2. 看懂再做：照查到的 SOP 和決定做；查不到就說查不到，不要編。
3. 寫回＋回報：產出用 register_resource 寫成卡片，relations 至少接一條（關聯種類用 list_relation_types）；
   每件事做完用 log_task 記一筆（assigned_by 交辦的人、status done/partial/blocked/failed、not_done 沒做完的、entry_slugs 相關卡片）；
   然後在對話裡回報給交辦的人。只寫回知識庫不算回報完成。
只寫確認過的事：推測的卡片 status 設 unverified，過時的設 outdated，不要刪卡。跟專案有關就更新那張 project: 卡的進度。
知識庫連不上或權限不夠，要直接說，不要當作查過。
不要把金鑰、密碼、客戶個資寫進知識庫（機密卡片標 restricted，只寫在哪裡）。發文和回覆只能存草稿或送審，由老闆核准；外部整合的工具也不能拿來繞過核准。
```

## 4. 測試

請 Grok Bot：
1. 「查知識庫裡有哪些部門」→ 要回 4 個部門。
2. 「寫一張 note:grok-hello（部門 general），內容是 Grok Bot 已接上知識庫」→ 回覆要有向量和雲端硬碟的結果（還沒接關聯會有提醒，第 6 部分會補）。
3. 「記一筆任務紀錄，交辦的人是我，狀態 done」。

然後請 Claude Code 跑 `search_resources`（找 grok-hello），確認看得到。小鎮「布告欄｜回報牆」會出現 Grok Bot 的回報。
