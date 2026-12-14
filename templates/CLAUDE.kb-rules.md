<!-- 數據小鎮：中央知識庫規矩。加在你的 CLAUDE.md 最後面（全部專案用就放 ~/.claude/CLAUDE.md）。 -->

## 中央知識庫：先查、看懂再做、寫回並回報

我有一個中央知識庫（MCP 伺服器 `knowledge-mcp`）。所有工作都照這三步：

1. **先查**：動手前用 `search_resources` 或 `semantic_search` 找相關卡片（SOP、之前的決定、專案、人），再用 `get_graph` 看它連到哪些卡。
2. **看懂再做**：照查到的 SOP 和決定做。查不到就直接說查不到，不要自己編；跟知識庫寫的不一樣時，先問我。
3. **寫回＋回報**：
   - 有產出（文件、SOP、決定、檔案、整理好的資料）就用 `register_resource` 寫成卡片，`relations` 至少接一條到相關的卡（專案、人、工具、上層 SOP）。關聯種類只用 `list_relation_types` 裡的。
   - 檔案（圖片、PDF、影片）先用 `upload_file` 放到 Bunny，再在卡片裡引用。
   - 每件事做完用 `log_task` 記一筆：`assigned_by` 寫誰交辦的、`status` 寫 done／partial／blocked／failed、`not_done` 寫沒做完或沒驗證的部分、`entry_slugs` 寫相關卡片。
   - **在對話裡跟交辦的人回報**：做了什麼、寫了哪些卡、還差什麼。只寫回知識庫不算回報完成。

其他規矩：
- slug 用 `種類:名稱`（小寫英數和 `-`），例如 `sop:refund-flow`、`project:data-town`、`person:amy`。同一件事先查有沒有卡，有就更新，不要另開一張。
- 不要把金鑰、通行碼、密碼、客戶個資寫進卡片或任務紀錄。
- 發文、回留言、回私訊只能存草稿或送審（`add_draft`、`add_reply_for_approval`），由老闆在小鎮網頁核准，不要想辦法繞過。
- 每週我說「整理知識圖譜」時，跑 `graph_health`，把孤兒卡和可能重複的卡列給我確認再補關聯。
