// 小鎮右側面板。所有讀寫都透過 Supabase（RLS 擋權限）或 social-send（只有 owner 能核准、發送）。
// 這裡不會自動核准或發送任何東西：只有老闆按「核准」才會送出。
import { callFn, esc, fmt, supabase } from "./supabase.js";

const panel = document.getElementById("panel");
export function closePanel() { panel.classList.remove("open"); panel.innerHTML = ""; }
const show = (html) => { panel.innerHTML = `<div class="row" style="justify-content:space-between"><span></span><button data-close>關閉</button></div>${html}`; panel.classList.add("open"); };
panel.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closePanel(); });
const msg = (text, bad = false) => `<p class="${bad ? "warn" : "muted"}">${esc(text)}</p>`;
const STATUS = { draft: "草稿", scheduling: "送出中", scheduled: "已排程", published: "已發布", failed: "失敗", rejected: "退回", cancelled: "已撤回", superseded: "已改期",
  pending: "待審", approved: "已核准", sent: "已送出", decided: "已決定" };
const tone = (s) => (["published", "sent", "decided", "scheduled"].includes(s) ? "ok" : ["failed", "rejected"].includes(s) ? "bad" : "warn");

async function guard(fnc, after) {
  try { await fnc(); } catch (e) { alert(e.message ?? String(e)); }
  after?.();
}

const views = {
  login() {
    show(`<h2>登入小鎮</h2><p class="muted">用老闆加進名單的 Email 登入，會寄一封登入連結給你。</p>
      <div class="row"><input id="email" type="email" placeholder="you@example.com" style="flex:1"><button class="primary" id="send">寄登入連結</button></div><div id="out"></div>`);
    panel.querySelector("#send").onclick = async () => {
      const email = panel.querySelector("#email").value.trim();
      const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin } });
      panel.querySelector("#out").innerHTML = error ? msg(`寄不出去：${error.message}`, true) : msg("已寄出，去信箱點連結就會回到小鎮。");
    };
  },
  denied(_me, d) { show(`<h2>${esc(d.name)}</h2>${msg("這棟只有老闆（owner）能進。")}`); },
  dept(_me, d) { show(`<h2>${esc(d.label.split("｜")[0])}</h2><p>${esc(d.label)}</p><p class="muted">部門樓只顯示數字。要看卡片內容，請用 Claude Code 或 Grok Bot 連中央知識庫查。</p>`); },

  async boss() {
    const { data, error } = await supabase.from("boss_pending").select("*").order("status").order("due_at", { nullsFirst: false }).limit(50);
    if (error) return show(msg(error.message, true));
    show(`<h2>老闆待辦</h2><p class="muted">過了期限也不會自動決定，一定要你按。</p>` + (data.length ? data.map((p) => `
      <div class="card"><div class="row"><b>${esc(p.title)}</b><span class="tag ${tone(p.status)}">${STATUS[p.status] ?? p.status}</span></div>
      ${p.description ? `<p>${esc(p.description)}</p>` : ""}<p class="muted">期限：${fmt(p.due_at) || "未定"}｜提出：${esc(p.proposed_by ?? "")}</p>
      ${p.status === "pending" ? `<div class="row">${(p.options.length ? p.options : ["同意"]).map((o) => `<button data-decide="${p.id}" data-choice="${esc(o)}">${esc(o)}</button>`).join("")}<button class="danger" data-cancel="${p.id}">取消這件</button></div>` : `<p>決定：${esc(p.decision ?? "（取消）")}｜${fmt(p.decided_at)}</p>`}
      </div>`).join("") : msg("目前沒有待決定的事。")));
    panel.querySelectorAll("[data-decide]").forEach((b) => b.onclick = () => guard(async () => {
      const { error } = await supabase.rpc("decide_pending", { p_id: Number(b.dataset.decide), p_choice: b.dataset.choice, p_cancel: false }); if (error) throw error;
    }, () => views.boss()));
    panel.querySelectorAll("[data-cancel]").forEach((b) => b.onclick = () => confirm("確定取消這件？") && guard(async () => {
      const { error } = await supabase.rpc("decide_pending", { p_id: Number(b.dataset.cancel), p_choice: null, p_cancel: true }); if (error) throw error;
    }, () => views.boss()));
  },

  async calendar(me) {
    const [{ data, error }, { data: accounts }] = await Promise.all([
      supabase.from("drafts").select("*").not("status", "in", "(superseded)").order("scheduled_at", { nullsFirst: true }).limit(100),
      supabase.from("social_accounts").select("platform, account_name, zernio_account_id"),
    ]);
    if (error) return show(msg(error.message, true));
    const owner = me.role === "owner";
    show(`<h2>發文月曆</h2><p class="muted">${owner ? "按「核准排程」才會送到 Zernio。發布前 10 分鐘內不能撤回。" : "你可以新增草稿；核准、改期只有老闆能做。"}</p>
      <details class="card"><summary>新增草稿</summary>
        <div class="row"><select id="acc">${(accounts ?? []).map((a) => `<option value="${esc(a.zernio_account_id)}|${esc(a.platform)}">${esc(a.platform)}｜${esc(a.account_name)}</option>`).join("")}</select>
        <input id="when" type="datetime-local"></div><textarea id="content" placeholder="貼文內容"></textarea>
        <input id="img" placeholder="圖片網址（https，Instagram 一定要）" style="width:100%"><button class="primary" id="add">存成草稿</button></details>
      ${data.map((d) => `<div class="card"><div class="row"><b>${esc(d.platform)}</b><span class="tag ${tone(d.status)}">${STATUS[d.status] ?? d.status}</span>
        <span class="muted">${fmt(d.scheduled_at) || "還沒排時間"}｜第 ${d.revision} 版</span></div>
        <p style="white-space:pre-wrap">${esc(d.content)}</p>${d.image_url ? `<p class="muted">圖：${esc(d.image_url)}</p>` : ""}
        ${d.send_result ? `<p class="muted">${esc(d.send_result)}</p>` : ""}${d.reject_reason ? `<p class="muted">退回原因：${esc(d.reject_reason)}</p>` : ""}
        ${owner ? `<div class="row">
          ${["draft", "failed"].includes(d.status) ? `<button class="primary" data-act="approve_draft" data-id="${d.id}">核准排程</button><button data-act="reject_draft" data-id="${d.id}">退回</button>` : ""}
          ${d.status === "scheduled" ? `<button data-act="withdraw_draft" data-id="${d.id}">撤回</button>` : ""}
          ${["draft", "failed", "scheduled", "rejected"].includes(d.status) ? `<button data-act="reschedule_draft" data-id="${d.id}">改期</button>` : ""}
        </div>` : ""}</div>`).join("") || msg("還沒有草稿。")}`);
    panel.querySelector("#add").onclick = () => guard(async () => {
      const [acc, platform] = panel.querySelector("#acc").value.split("|");
      const when = panel.querySelector("#when").value;
      const { error } = await supabase.from("drafts").insert({ platform, zernio_account_id: acc || null, content: panel.querySelector("#content").value,
        image_url: panel.querySelector("#img").value.trim() || null, scheduled_at: when ? new Date(when).toISOString() : null, status: "draft" });
      if (error) throw error;
    }, () => views.calendar(me));
    panel.querySelectorAll("[data-act]").forEach((b) => b.onclick = () => {
      const action = b.dataset.act, id = Number(b.dataset.id);
      const body = { action, id };
      if (action === "reject_draft") { body.reason = prompt("退回原因？"); if (!body.reason) return; }
      if (action === "reschedule_draft") { const t = prompt("新的時間（例如 2026-12-20 20:00，台北時間）"); if (!t) return; body.when = new Date(t.replace(" ", "T") + "+08:00").toISOString(); }
      if (action === "approve_draft" && !confirm("確定核准？核准後會送到 Zernio 排程。")) return;
      b.disabled = true;
      guard(async () => { const r = await callFn("social-send", body); if (r.dry_run) alert("試跑模式：沒有真的送出。"); }, () => views.calendar(me));
    });
  },

  async replies() {
    const { data, error } = await supabase.from("reply_approvals").select("*").in("status", ["pending", "failed", "approved"]).order("created_at", { ascending: false }).limit(50);
    if (error) return show(msg(error.message, true));
    show(`<h2>審批中心</h2><p class="muted">留言和私訊的回覆都要你按「核准送出」才會發。</p>` + (data.map((r) => `
      <div class="card"><div class="row"><b>${esc(r.platform)}｜${r.kind === "dm" ? "私訊" : "留言"}</b><span class="tag ${tone(r.status)}">${STATUS[r.status] ?? r.status}</span><span class="muted">${esc(r.target_name ?? "")}</span></div>
      <p>對方：${esc(r.original_text)}</p><textarea data-reply="${r.id}">${esc(r.ai_reply ?? "")}</textarea>
      ${r.send_result ? `<p class="muted">${esc(r.send_result)}</p>` : ""}
      ${["pending", "failed"].includes(r.status) ? `<div class="row"><button data-save="${r.id}">存回覆</button><button class="primary" data-approve="${r.id}">核准送出</button><button data-reject="${r.id}">不回</button></div>` : ""}</div>`).join("") || msg("沒有待審的回覆。")));
    const text = (id) => panel.querySelector(`[data-reply="${id}"]`).value;
    panel.querySelectorAll("[data-save]").forEach((b) => b.onclick = () => guard(async () => {
      const { error } = await supabase.from("reply_approvals").update({ ai_reply: text(b.dataset.save) }).eq("id", b.dataset.save); if (error) throw error;
    }, () => views.replies()));
    panel.querySelectorAll("[data-approve]").forEach((b) => b.onclick = () => confirm("確定送出這則回覆？") && guard(async () => {
      b.disabled = true; await callFn("social-send", { action: "approve_reply", id: Number(b.dataset.approve), text: text(b.dataset.approve) });
    }, () => views.replies()));
    panel.querySelectorAll("[data-reject]").forEach((b) => b.onclick = () => guard(() => callFn("social-send", { action: "reject_reply", id: Number(b.dataset.reject) }), () => views.replies()));
  },

  async metrics() {
    const since = new Date(Date.now() - 14 * 86400_000).toISOString().slice(0, 10);
    const { data, error } = await supabase.from("platform_daily_metrics").select("*").gte("day", since).order("day", { ascending: false });
    if (error) return show(msg(error.message, true));
    show(`<h2>社群數據（14 天）</h2><table><tr><th>日期</th><th>平台</th><th>帳號</th><th>粉絲</th><th>觸及</th><th>互動</th></tr>
      ${data.map((m) => `<tr><td>${m.day}</td><td>${esc(m.platform)}</td><td>${esc(m.account)}</td><td>${m.followers ?? ""}</td><td>${m.reach ?? ""}</td><td>${m.engagement ?? ""}</td></tr>`).join("")}</table>
      ${data.length ? "" : msg("還沒有數據。Zernio 接好之後，每小時會自動更新。")}`);
  },

  async expenses() {
    const { data, error } = await supabase.from("ai_expenses").select("*").order("day", { ascending: false }).limit(100);
    if (error) return show(msg(error.message, true));
    const total = data.reduce((s, e) => s + (e.currency === "TWD" ? Number(e.amount) : 0), 0);
    show(`<h2>AI 支出</h2><p>最近 100 筆裡台幣合計：<b>${total.toLocaleString("zh-TW")}</b></p>
      <div class="row card"><input id="tool" placeholder="工具"><input id="amt" type="number" min="0" step="0.01" placeholder="金額"><input id="cur" value="TWD" size="4"><input id="why" placeholder="用途"><button class="primary" id="add">新增</button></div>
      <table><tr><th>日期</th><th>工具</th><th>金額</th><th>用途</th></tr>${data.map((e) => `<tr><td>${e.day}</td><td>${esc(e.tool_name)}</td><td>${e.amount} ${esc(e.currency)}</td><td>${esc(e.purpose ?? "")}</td></tr>`).join("")}</table>`);
    panel.querySelector("#add").onclick = () => guard(async () => {
      const { error } = await supabase.from("ai_expenses").insert({ tool_name: panel.querySelector("#tool").value, amount: Number(panel.querySelector("#amt").value),
        currency: panel.querySelector("#cur").value.toUpperCase(), purpose: panel.querySelector("#why").value || null });
      if (error) throw error;
    }, () => views.expenses());
  },

  async reports() {
    const { data, error } = await supabase.rpc("town_reports", { p_limit: 50 });
    if (error) return show(msg(error.message, true));
    const NAME = { done: "完成", partial: "部分完成", blocked: "卡住", failed: "失敗" };
    show(`<h2>回報牆</h2><p class="muted">Claude Code、Grok Bot 每做完一件事都要回報在這裡（誰交辦、結果、沒做完的）。</p>` + (data.map((t) => `
      <div class="card"><div class="row"><b>${esc(t.task)}</b><span class="tag ${t.status === "done" ? "ok" : t.status === "partial" ? "warn" : "bad"}">${NAME[t.status] ?? t.status}</span></div>
      <p class="muted">${fmt(t.created_at)}｜${esc(t.client ?? t.agent)}${t.assigned_by ? `｜交辦：${esc(t.assigned_by)}` : ""}</p>
      ${t.result ? `<p>${esc(t.result)}</p>` : ""}${t.not_done ? `<p class="muted">沒做完：${esc(t.not_done)}</p>` : ""}
      ${t.entry_slugs?.length ? `<p class="muted">相關卡片：${t.entry_slugs.map(esc).join("、")}</p>` : ""}</div>`).join("") || msg("還沒有回報。")));
  },
};

export function openPanel(key, me, data) { views[key]?.(me, data); }
