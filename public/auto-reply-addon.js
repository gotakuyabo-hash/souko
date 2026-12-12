(function () {
  "use strict";
  const DB_NAME = "chatwork_ai_reply_refs";
  const STORE_NAME = "pairs";
  const PAIR_URL = "/auto_reply_reference_pairs.json";
  let memoryPairs = [];
  let initialized = false;
  let lastMatches = {};
  let lastHistory = {};
  const RECENT_HISTORY_LIMIT = 50;
  const RELATED_HISTORY_LIMIT = 20;

  function openDb() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return reject(new Error("IndexedDBが利用できません"));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("room_id", "room_id", { unique: false });
        store.createIndex("category", "category", { unique: false });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function readAll() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  }

  async function writeMany(pairs) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      pairs.forEach(p => store.put(normalizePair(p)));
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    });
  }

  function normalizePair(p) {
    return {
      id: p.id != null ? String(p.id) : (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
      date: p.date || "",
      category: p.category || "その他取引先・個別",
      room_id: p.room_id != null ? String(p.room_id) : "",
      room_name: p.room_name || "",
      judgment: p.judgment === "軽い修正" ? "軽い修正" : "そのまま",
      edit_rate: Number(p.edit_rate || 0),
      intent_hint: p.intent_hint || "",
      incoming_context: p.incoming_context || "",
      incoming_latest: p.incoming_latest || p.incoming_context || "",
      ideal_reply: p.ideal_reply || ""
    };
  }

  async function init() {
    if (initialized) return memoryPairs;
    initialized = true;
    try {
      const cached = await readAll();
      if (cached.length) {
        memoryPairs = cached;
      } else {
        const res = await fetch(PAIR_URL, { cache: "no-cache" });
        if (!res.ok) throw new Error("参照データの取得に失敗しました");
        const data = await res.json();
        const pairs = Array.isArray(data) ? data.map(normalizePair) : [];
        memoryPairs = pairs;
        await writeMany(pairs);
      }
    } catch (e) {
      if (!memoryPairs.length) console.warn("過去履歴参照の初期化:", e.message);
    }
    return memoryPairs;
  }

  async function addPair(pair) {
    const normalized = normalizePair(pair);
    const i = memoryPairs.findIndex(p => String(p.id) === normalized.id);
    if (i >= 0) memoryPairs[i] = normalized;
    else memoryPairs.push(normalized);
    await writeMany([normalized]);
    return normalized;
  }

  async function mergeImport(file) {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error("JSON配列ではありません");
    const pairs = data.map(normalizePair);
    await writeMany(pairs);
    const byId = new Map(memoryPairs.map(p => [String(p.id), p]));
    pairs.forEach(p => byId.set(String(p.id), p));
    memoryPairs = Array.from(byId.values());
    return pairs.length;
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(memoryPairs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "auto_reply_reference_pairs.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function detectCategory(roomName) {
    const s = String(roomName || "");
    if (/shopee/i.test(s)) return "Shopee発送代行";
    if (/fba|ラクロジ/i.test(s)) return "FBAラクロジ";
    if (/社内|自社|社内連絡/i.test(s)) return "社内・自社";
    return "その他取引先・個別";
  }

  function tokenize(text) {
    const s = String(text || "").toLowerCase();
    const words = s.match(/[a-z0-9]+|[\u30a0-\u30ff\u3040-\u309f\u4e00-\u9faf]+/g) || [];
    const stop = new Set(["です", "ます", "いた", "して", "した", "する", "の", "に", "を", "は", "が", "と", "で"]);
    return new Set(words.join(" ").split(/\s+/).filter(w => w && !stop.has(w)));
  }

  function jaccard(a, b) {
    if (!a.size && !b.size) return 0;
    let same = 0;
    a.forEach(w => { if (b.has(w)) same++; });
    return same / new Set([...a, ...b]).size;
  }

function findSimilarPairs(params) {
    const roomId = String(params.roomId || "");
    const roomName = String(params.roomName || "");
    const category = detectCategory(roomName);
    const queryText = [params.incomingLatest, params.incomingContext, params.instructionMemo].filter(Boolean).join("\n");
    const queryTokens = tokenize(queryText);
    const business = ["order id", "arrangement", "連携解除", "セット組", "在庫", "納品", "csv", "請求", "アカウント", "追跡番号", "集荷"];
    const queryLower = queryText.toLowerCase();

    return memoryPairs.map(pair => {
      let score = 0;
      if (roomId && String(pair.room_id) === roomId) score += 10;
      if (pair.category === category) score += 3;

      // ↓ ここを .toLower() から .toLowerCase() に修正しました
      const hay = [pair.incoming_latest, pair.incoming_context, pair.intent_hint].filter(Boolean).join("\n").toLowerCase();

      business.forEach(k => {
        if (queryLower.includes(k) && hay.includes(k)) score += 1.5;
      });
      score += jaccard(queryTokens, tokenize(hay)) * 6;
      if (pair.judgment === "そのまま" || Number(pair.edit_rate) === 0) score += 2;
      return { pair, score };
    }).sort((a, b) => b.score - a.score).slice(0, 5).filter(x => x.score > 0);
  }

  function buildFewShot(matches) {
    return matches.map((m, i) => {
      const p = m.pair;
      return `事例${i + 1}\n状況: ${p.incoming_context || "なし"}\n相手の最新文: ${p.incoming_latest || "なし"}\n対応方針: ${p.intent_hint || "なし"}\n確定返信: ${p.ideal_reply || "なし"}`;
    }).join("\n\n");
  }

  function cleanMessageBody(body) {
    return String(body || "")
      .replace(/\[rp aid=\d+ to=\d+-\d+\][^\n]*\n?/gi, "")
      .replace(/\[To:\d+\][^\n]*\n?/gi, "")
      .replace(/\[toall\]/gi, "")
      .replace(/\[reply\][^\n]*\n?/gi, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function historyText(messages) {
    return (Array.isArray(messages) ? messages : []).map(m => {
      const name = m.account && m.account.name ? m.account.name : "";
      const body = cleanMessageBody(m.body);
      if (!body) return "";
      const date = m.send_time
        ? new Date(Number(m.send_time) * 1000).toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
        : "";
      return `${date ? `[${date}] ` : ""}${name ? name + ": " : ""}${body}`.slice(0, 500);
    }).filter(Boolean).join("\n");
  }

  function selectHistory(messages, latestText) {
    const list = (Array.isArray(messages) ? messages : []).filter(m => cleanMessageBody(m.body));
    const recent = list.slice(-RECENT_HISTORY_LIMIT);
    const recentSet = new Set(recent);
    const older = list.filter(m => !recentSet.has(m));
    const queryTokens = tokenize([latestText, cleanMessageBody(list[list.length - 1]?.body)].filter(Boolean).join("\n"));

    const ranked = older.map(m => {
      const body = cleanMessageBody(m.body);
      const score = jaccard(queryTokens, tokenize(body));
      return { m, score };
    }).sort((a, b) => b.score - a.score)
      .filter(x => x.score > 0)
      .slice(0, RELATED_HISTORY_LIMIT)
      .sort((a, b) => Number(a.m.send_time || 0) - Number(b.m.send_time || 0))
      .map(x => x.m);

    return { recent, related: ranked };
  }

  async function fetchHistory(m) {
    if (!m.roomId) return { recent: [], related: [] };
    try {
      const data = await callApi("get_room_data", { room_id: m.roomId });
      return selectHistory(data.messages || [], m.body || m.context || "");
    } catch (e) {
      console.warn("履歴参照の取得に失敗しました:", e.message);
      return { recent: [], related: [] };
    }
  }

  function buildReferenceText(matches, history) {
    const parts = [];
    const fewShot = buildFewShot(matches);
    if (fewShot) parts.push("類似した過去事例（最大5件）\n" + fewShot);
    if (history.recent && history.recent.length) {
      parts.push("直近のやり取り（最大50件）\n" + historyText(history.recent));
    }
    if (history.related && history.related.length) {
      parts.push("今回の内容に関連する過去メッセージ（最大20件）\n" + historyText(history.related));
    }
    return parts.join("\n\n");
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function render(key) {
    const host = document.getElementById("ai_addon_" + key);
    if (!host) return;
    host.innerHTML = `
      <div class="mt-2 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3 space-y-2">
        <input id="ai_memo_${key}" type="text" class="inp bg-white" placeholder="AIへの指示メモ（任意）">
        <div class="flex gap-2">
          <button type="button" onclick="AutoReplyAddon.generate('${key}','通常',this)" class="btn btn-ai flex-1">✨ 履歴を参照して生成</button>
          <button type="button" onclick="AutoReplyAddon.manage()" class="btn btn-sub shrink-0" title="ナレッジ管理">📚</button>
        </div>
        <textarea id="ai_result_${key}" rows="6" class="inp bg-white" placeholder="生成された返信案（編集できます）"></textarea>
        <div class="grid grid-cols-3 gap-2">
          <button type="button" onclick="AutoReplyAddon.generate('${key}','通常',this)" class="btn btn-sub btn-s">通常</button>
          <button type="button" onclick="AutoReplyAddon.generate('${key}','より丁寧め',this)" class="btn btn-sub btn-s">より丁寧め</button>
          <button type="button" onclick="AutoReplyAddon.generate('${key}','簡潔め',this)" class="btn btn-sub btn-s">簡潔め</button>
        </div>
        <div class="flex gap-2">
          <button type="button" onclick="AutoReplyAddon.copy('${key}')" class="btn btn-sub flex-1">📋 コピー</button>
          <button type="button" onclick="AutoReplyAddon.send('${key}',this)" class="btn btn-ok flex-1">📤 Chatworkに送信</button>
        </div>
        <button type="button" onclick="AutoReplyAddon.save('${key}',this)" class="btn btn-sub w-full">★ 良い返信として保存（ナレッジ蓄積）</button>
        <button type="button" onclick="AutoReplyAddon.toggleMatches('${key}',this)" class="text-xs font-bold text-indigo-700 py-1">▼ 参照した過去事例（0件）</button>
        <div id="ai_matches_${key}" class="hidden space-y-2"></div>
      </div>`;
  }

  async function open(key) {
    await init();
    render(key);
    await generate(key, "通常");
  }

  async function generate(key, tone, btn) {
    await init();
    const m = window.messageStore && window.messageStore[key] || {};
    const memo = (document.getElementById("ai_memo_" + key)?.value || "").trim();
    const matches = findSimilarPairs({
      roomId: m.roomId,
      roomName: m.roomName,
      incomingLatest: m.body || "",
      incomingContext: m.context || "",
      instructionMemo: memo
    });
    lastMatches[key] = matches;
    const history = await fetchHistory(m);
    lastHistory[key] = history;
    const referenceText = buildReferenceText(matches, history);
    const result = document.getElementById("ai_result_" + key);
    if (btn) { btn.disabled = true; btn.textContent = "生成中…"; }
    try {
      const data = await callApi("generate_ai_reply", {
        room_id: m.roomId,
        room_name: m.roomName || "ルーム",
        context: m.context || m.body || "",
        incoming_latest: m.body || "",
        custom_prompt: memo,
        instructionMemo: memo,
        tone,
        few_shot: referenceText
      });
      const text = data.ai_reply || "";
      if (result) result.value = text;
      const main = document.getElementById("reply_text_" + key);
      if (main && text) main.value = text;
      updateMatches(key);
    } catch (e) {
      alert("AI返信案の生成に失敗しました: " + e.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = tone === "通常" ? "通常" : tone; }
    }
  }

  function updateMatches(key) {
    const matches = lastMatches[key] || [];
    const history = lastHistory[key] || { recent: [], related: [] };
    const host = document.getElementById("ai_matches_" + key);
    const toggle = host?.previousElementSibling;
    if (toggle) {
      toggle.textContent = "▼ 参照内容（直近" + history.recent.length + "件・関連" + history.related.length + "件・類似事例" + matches.length + "件）";
    }
    if (host) {
      const historyHtml = `
        <div class="rounded-lg bg-white border p-2 text-xs space-y-1">
          <b>このルームの履歴</b>
          <div>直近${history.recent.length}件・今回の内容に関連する過去メッセージ${history.related.length}件を参照</div>
        </div>`;
      host.innerHTML = historyHtml + matches.map(x => `
        <div class="rounded-lg bg-white border p-2 text-xs space-y-1">
          <b>${esc(x.pair.room_name || "ルーム未設定")} / ${esc(x.pair.category)}</b>
          <div>相手: ${esc(x.pair.incoming_latest || "")}</div>
          <div>方針: ${esc(x.pair.intent_hint || "")}</div>
          <div>返信: ${esc(x.pair.ideal_reply || "")}</div>
        </div>`).join("");
    }
  }

  function toggleMatches(key) {
    const host = document.getElementById("ai_matches_" + key);
    if (!host) return;
    host.classList.toggle("hidden");
  }

  async function copy(key) {
    const text = document.getElementById("ai_result_" + key)?.value || "";
    await navigator.clipboard.writeText(text);
    showToast("コピーしました");
  }

  async function send(key, btn) {
    const text = document.getElementById("ai_result_" + key)?.value.trim() || "";
    if (!text) { showToast("返信文がありません"); return; }
    const main = document.getElementById("reply_text_" + key);
    if (main) main.value = text;
    if (typeof sendReplyForMessage === "function") await sendReplyForMessage(key, btn);
  }

  async function save(key) {
    await init();
    const m = window.messageStore && window.messageStore[key] || {};
    const text = document.getElementById("ai_result_" + key)?.value.trim() || "";
    if (!text) { showToast("保存する返信文がありません"); return; }
    await addPair({
      id: "local-" + Date.now(),
      date: new Date().toISOString(),
      category: detectCategory(m.roomName),
      room_id: m.roomId,
      room_name: m.roomName,
      judgment: "そのまま",
      edit_rate: 0,
      intent_hint: (document.getElementById("ai_memo_" + key)?.value || "").trim(),
      incoming_context: m.context || "",
      incoming_latest: m.body || "",
      ideal_reply: text
    });
    showToast("良い返信をナレッジに保存しました");
  }

  function manage() {
    let modal = document.getElementById("ai_ref_modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "ai_ref_modal";
      modal.style.cssText = "position:fixed;inset:0;z-index:100;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px";
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="bg-white rounded-2xl p-5 w-full max-w-md space-y-3">
        <div class="flex items-center justify-between"><b>過去履歴ナレッジ管理</b><button type="button" onclick="AutoReplyAddon.closeManage()">×</button></div>
        <div id="ai_ref_count" class="text-sm text-slate-600">読み込み中…</div>
        <label class="btn btn-sub w-full cursor-pointer">JSONをインポート<input id="ai_ref_file" type="file" accept=".json,application/json" class="hidden" onchange="AutoReplyAddon.importFile(this.files[0])"></label>
        <button type="button" onclick="AutoReplyAddon.export()" class="btn btn-main w-full">ナレッジをエクスポート</button>
      </div>`;
    init().then(() => { document.getElementById("ai_ref_count").textContent = "現在の総事例数：" + memoryPairs.length + "件"; });
  }

  function closeManage() {
    const modal = document.getElementById("ai_ref_modal");
    if (modal) modal.remove();
  }

  async function importFile(file) {
    if (!file) return;
    try {
      const count = await mergeImport(file);
      document.getElementById("ai_ref_count").textContent = "現在の総事例数：" + memoryPairs.length + "件（" + count + "件をインポート）";
      showToast("ナレッジをマージしました");
    } catch (e) { alert("インポート失敗: " + e.message); }
  }

  window.AutoReplyAddon = { init, open, render, generate, copy, send, save, manage, closeManage, importFile, export: exportJson, toggleMatches };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => init());
  else init();
})();
