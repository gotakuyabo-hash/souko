/**
 * Chatwork 未読バーストコックピット用 Cloud Functions
 *
 *   api                     … 画面から呼ぶ入口
 *   syncChatworkToFirestore … 1分ごとの Chatwork → Firestore 同期
 *
 * ▼ 秘密の値（firebase functions:secrets:set で登録）
 *   APP_SECRET          … 画面で入力する合言葉
 *   OPENAI_API_KEY      … OpenAI（ChatGPT）APIキー
 *   CW_TOKEN_STAFF      … ラクロジスタッフアカウントのChatwork APIトークン
 *   CW_TOKEN_MATSUSHITA … 松下アカウントのChatwork APIトークン
 *   LINE_CHANNEL_SECRET … LINE公式アカウント（Messaging API）のチャネルシークレット
 *                         （送信用のトークンは、チャネルIDとこのシークレットから自動で取得する）
 *
 * ▼ LINE公式アカウント（画面のアカウント選択で「LINE」を選ぶ）
 *   lineWebhook … LINEからメッセージを受け取る入口（LINE DevelopersのWebhook URLに登録）
 *   Chatworkと同じ cw_rooms・本文コレクション・cw_handled に「line」アカウントとして保存するので、
 *   画面の要対応・仕分け・対応済みの仕組みをそのまま使える
 *   line_users/{u_ユーザーID|g_グループID|r_トークルームID} … LINEの相手と、画面用のルームID（数字）の対応
 *   line_rooms/{ルームID}                                  … 画面用のルームID → LINEの送り先
 *
 * ▼ 普通の設定（functions/.env）
 *   STAFF_ACCOUNT_IDS … 自社スタッフ個人のChatworkアカウントID（カンマ区切り）
 *   BOT_ACCOUNT_IDS   … 通知用のチャットボットのChatworkアカウントID（カンマ区切り）。
 *                       スタッフだけのルームかを調べる時はいないものとして扱い、社内ルームでは自社の発言として扱う（要対応に出さない）
 *   AUTH_GEN          … 合言葉ログインの世代番号
 *   LEARN_ACCOUNT_IDS … Chatworkで直接送った返信をAI添削ログに入れる対象のアカウントID（渡辺さんの個人アカウントなど）。
 *                       ラクロジスタッフ・松下のアカウントは自動で対象になる
 *
 * ▼ サーバー用データの保存先（Firestore）
 *   cw_server/later_{アカウント}   … 「後で対応」リスト
 *   cw_server/option_overrides   … オプション加入状況の手動修正
 *   cw_server/sync_{アカウント}    … 同期の進み具合
 *
 * ▼ ルームごとの「状況の整理」メモ
 *   cw_room_notes/{ルームID} … AIで整理して担当者が保存した状況。AI返信を作るときに一緒に渡す
 *
 * ▼ 送り状の記録
 *   shipments/{yamato|sagawa}_{追跡番号} … 発行済みCSVから取り込んだ送り状（住所・電話番号は保存しない）
 *     配送管理アプリ（USyoshida.html）・まとまるくんからも同じ形で保存する（どのアプリで取り込んでも同じ記録）
 *     同じ内容の送り状はもう一度書き込まない（書き込み回数を減らす）
 *
 * ▼ USアプリ（配送管理アプリ USyoshida.html）への出荷依頼
 *   deliveryClients/{US_CLIENT_ID}/cockpitRequests/{ID} … コックピットから送ったNo.の依頼。USアプリに一覧で出る
 *   US_CLIENT_ID は functions/.env で変更可（初期値 150）
 *
 * ▼ 要対応の仕分け（同期のときにAIが自動で判定）
 *   cw_rooms/{アカウント}_{ルームID} の triage（none=返信不要 / easy=すぐ返せる / check=要確認）と triageFor（判定したメッセージID）
 *   triageSub（要確認の種類：order=依頼（出荷・作業） / ship=出荷・追跡 / bill=請求・料金 / trouble=トラブル / system=システム / shopee=Shopee連携 / medicarry=Medicarry（link-shop様・株式会社Medi carry） / other=その他）
 *     ※ 以前の request（依頼）は order に、share（共有）は other に読み替える
 *   本文コレクションの triagePoint（相手の用件・確認すること。40文字ほど）
 *   本文コレクションの triageTpl（おすすめ定型文 [{ id, name }]。最大3つ）
 *
 * ▼ Chatworkで直接送った返信（コックピットを使わずに送ったもの）
 *   ai_brushup_feedback/cw_{メッセージID} … AI添削ログに「Chatwork直接」として追加（source: "chatwork_direct"）
 *   cw_sent_marks/{ルームID}             … コックピットから送った文の目印（二重に記録しないため）
 */

const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { GoogleAuth } = require("google-auth-library");

admin.initializeApp();
const db = admin.firestore();

const REGION = "asia-northeast1";
const APP_SECRET = defineSecret("APP_SECRET");
const OPENAI_API_KEY = defineSecret("OPENAI_API_KEY");
const CW_TOKEN_STAFF = defineSecret("CW_TOKEN_STAFF");
const CW_TOKEN_MATSUSHITA = defineSecret("CW_TOKEN_MATSUSHITA");
const LINE_CHANNEL_SECRET = defineSecret("LINE_CHANNEL_SECRET");
const ALL_SECRETS = [APP_SECRET, OPENAI_API_KEY, CW_TOKEN_STAFF, CW_TOKEN_MATSUSHITA, LINE_CHANNEL_SECRET];
// 画面共有通話（Daily.co）のAPIキー。api だけで使う
const DAILY_API_KEY = defineSecret("DAILY_API_KEY");

// 画面の「アカウント選択」の値 → トークン
const ACCOUNTS = {
  staff: CW_TOKEN_STAFF,
  matsushita: CW_TOKEN_MATSUSHITA
};
// LINE公式アカウント（Chatworkのトークンは使わない、画面用のアカウント名）
const LINE_ACC = "line";

const OPENAI_MODEL = "gpt-6-luna";   // 文章がいまいちなら "gpt-6-sol" に変えると高性能（料金は上がる）

// ==============================
// 小さな道具
// ==============================

// 1つのサーバーの中だけで使う一時保存
const memCache = new Map();
function cacheGet(key) {
  const hit = memCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.until) { memCache.delete(key); return null; }
  return hit.value;
}
function cachePut(key, value, sec) { memCache.set(key, { value, until: Date.now() + sec * 1000 }); }
function cacheRemove(key) { memCache.delete(key); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);

const MANUAL_FOLDER_ID = "15M1pYLXTcmZzS_uZEIEWrFNVJ8aNbnv2";
const MANUAL_DOC_ID = "1LtgeGZrbiQPM0Th2FW2i9ptnzaiKbBHbQx6KJwIOPHw";
const REPLY_SPREADSHEET_ID = "1wvWizv6Oa13fn6w_bvn0CL_m87-kCUoVaIOtpv_XnlA";
const REPLY_SPREADSHEET_GID = "0";
const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const GOOGLE_DOCS_SCOPE = "https://www.googleapis.com/auth/documents.readonly";
const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

async function googleApiGet(url, scopes) {
  const auth = new GoogleAuth({ scopes });
  const client = await auth.getClient();
  const token = await client.getAccessToken();
  const accessToken = typeof token === "string" ? token : token && token.token;
  if (!accessToken) throw new Error("Google APIの認証トークンを取得できませんでした");
  const res = await fetch(url, { headers: { Authorization: "Bearer " + accessToken } });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch (e) { throw new Error("Google APIの応答を解析できませんでした"); }
  if (!res.ok) {
    let accountEmail = "";
    try {
      const credentials = await auth.getCredentials();
      accountEmail = credentials && credentials.client_email ? credentials.client_email : "";
    } catch (e) {}
    const detail = data.error && data.error.message ? data.error.message : text;
    if (res.status === 403) {
      throw new Error("Googleドライブへのアクセス権限がありません。フォルダ共有に「" + (accountEmail || "実行サービスアカウント") + "」を閲覧者で追加してください。詳細: " + detail);
    }
    throw new Error("Google APIエラー (" + res.status + "): " + detail);
  }
  return data;
}

async function listManuals(fresh) {
  const cacheKey = "manuals:list:" + MANUAL_FOLDER_ID;
  if (fresh) cacheRemove(cacheKey);
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const q = "'" + MANUAL_FOLDER_ID + "' in parents"
    + " and mimeType='application/vnd.google-apps.document'"
    + " and trashed=false";
  const url = "https://www.googleapis.com/drive/v3/files?"
    + new URLSearchParams({
      q,
      fields: "files(id,name,modifiedTime)",
      pageSize: "100",
      orderBy: "name",
      includeItemsFromAllDrives: "true",
      supportsAllDrives: "true"
    }).toString();
  const data = await googleApiGet(url, [GOOGLE_DRIVE_SCOPE]);
  const manuals = (Array.isArray(data.files) ? data.files : [])
    .map(file => ({
      id: String(file.id || ""),
      name: String(file.name || ""),
      updatedAt: file.modifiedTime || null
    }))
    .filter(file => file.id)
    .sort((a, b) => a.name.localeCompare(b.name, "ja"));
  cachePut(cacheKey, manuals, 300);
  return manuals;
}

function extractGoogleDocText(content) {
  const parts = [];
  function visit(node) {
    if (!node) return;
    if (node.paragraph && Array.isArray(node.paragraph.elements)) {
      const text = node.paragraph.elements.map(element => {
        if (element.textRun && typeof element.textRun.content === "string") return element.textRun.content;
        return "";
      }).join("");
      if (text) parts.push(text);
    }
    if (node.table && Array.isArray(node.table.tableRows)) {
      node.table.tableRows.forEach(row => {
        if (!Array.isArray(row.tableCells)) return;
        row.tableCells.forEach(cell => {
          if (Array.isArray(cell.content)) cell.content.forEach(visit);
          parts.push("\n");
        });
      });
    }
    if (Array.isArray(node.content)) node.content.forEach(visit);
  }
  if (Array.isArray(content)) content.forEach(visit);
  return parts.join("").replace(/\n{3,}/g, "\n\n").trim();
}

async function getManualDocumentText(docId) {
  const id = String(docId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!id) throw new Error("マニュアルを選択してください");
  const cacheKey = "manual:doc:" + id;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const data = await googleApiGet(
    "https://docs.googleapis.com/v1/documents/" + encodeURIComponent(id) + "?includeTabsContent=false",
    [GOOGLE_DOCS_SCOPE]
  );
  const text = extractGoogleDocText(data.body && data.body.content).slice(0, 40000);
  cachePut(cacheKey, text, 1800);
  return text;
}

async function getManualSpreadsheetText(spreadsheetId, gid) {
  const id = String(spreadsheetId || REPLY_SPREADSHEET_ID).replace(/[^a-zA-Z0-9_-]/g, "");
  const requestedGid = String(gid || REPLY_SPREADSHEET_GID);
  if (!id) throw new Error("参照スプレッドシートを選択してください");

  const cacheKey = "manual:sheet:" + id + ":" + requestedGid;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const metadata = await googleApiGet(
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(id)
      + "?fields=sheets(properties(sheetId,title))",
    [GOOGLE_SHEETS_SCOPE]
  );
  const sheets = Array.isArray(metadata.sheets) ? metadata.sheets : [];
  const sheet = sheets.find(item => String(item.properties && item.properties.sheetId) === requestedGid)
    || sheets.find(item => item.properties && item.properties.sheetId === 0)
    || sheets[0];
  if (!sheet || !sheet.properties || !sheet.properties.title) {
    throw new Error("参照シートのタブを取得できませんでした");
  }

  const title = sheet.properties.title;
  const escapedTitle = "'" + String(title).replace(/'/g, "''") + "'";
  const valuesData = await googleApiGet(
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(id)
      + "/values/" + encodeURIComponent(escapedTitle)
      + "?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE",
    [GOOGLE_SHEETS_SCOPE]
  );
  const rows = Array.isArray(valuesData.values) ? valuesData.values : [];
  const text = rows.map(row =>
    row.map(cell => String(cell == null ? "" : cell).replace(/\r?\n/g, " ").trim()).join("\t")
  ).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 40000);
  if (!text) throw new Error("参照スプレッドシートに本文がありません");

  cachePut(cacheKey, text, 1800);
  return text;
}

async function generateManualDraft(params) {
  const docId = String(params.doc_id || MANUAL_DOC_ID).trim();
  const question = String(params.question || "").trim();
  if (!question) throw new Error("質問文を入力してください");

  const [manualText, manuals] = await Promise.all([
    getManualDocumentText(docId),
    listManuals(false)
  ]);
  const manual = manuals.find(item => item.id === docId);
  if (!manualText) throw new Error("マニュアル本文を取得できませんでした");

  const system = "マニュアルの内容を最優先の事実として回答してください。マニュアルに事実や根拠がない場合は推測せず、確認が必要である旨を伝えてください。余計な前置きや説明は省き、チャットにそのまま送信できる文面だけを作成してください。";
  const prompt = "【参照マニュアル】\n"
    + (manual ? manual.name : docId) + "\n\n"
    + "【マニュアル本文】\n" + manualText + "\n\n"
    + "【質問・問い合わせ内容】\n" + question;
  const draft = await callAI(prompt, { system, timeoutMs: 60000 });
  return { draft };
}

async function googleApiPost(url, scopes, body) {
  const auth = new GoogleAuth({ scopes });
  const client = await auth.getClient();
  const token = await client.getAccessToken();
  const accessToken = typeof token === "string" ? token : token && token.token;
  if (!accessToken) throw new Error("Google APIの認証トークンを取得できませんでした");
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch (e) { throw new Error("Google APIの応答を解析できませんでした"); }
  if (!res.ok) throw new Error("Google APIエラー (" + res.status + "): " + (data.error && data.error.message ? data.error.message : text));
  return data;
}

async function getManualContent(params) {
  if (params && params.spreadsheetId) {
    return {
      text: await getManualSpreadsheetText(params.spreadsheetId, params.gid),
      spreadsheetId: String(params.spreadsheetId || ""),
      gid: String(params.gid || REPLY_SPREADSHEET_GID)
    };
  }
  const docId = typeof params === "string" ? params : params && params.docId;
  return { text: await getManualDocumentText(docId), docId: String(docId || "") };
}

async function appendQaToSheet(params) {
  const spreadsheetId = String(params.spreadsheetId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const gid = String(params.gid || params.sheet_gid || REPLY_SPREADSHEET_GID);
  const items = Array.isArray(params.qaItems) ? params.qaItems.slice(0, 50) : [];
  if (!spreadsheetId) throw new Error("スプレッドシートを選択してください");
  if (!items.length) throw new Error("追記するQ&Aがありません");

  const metadata = await googleApiGet(
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(spreadsheetId)
      + "?fields=sheets(properties(sheetId,title))",
    ["https://www.googleapis.com/auth/spreadsheets"]
  );
  const sheets = Array.isArray(metadata.sheets) ? metadata.sheets : [];
  const target = sheets.find(item => String(item.properties && item.properties.sheetId) === gid)
    || sheets.find(item => item.properties && item.properties.sheetId === 0)
    || sheets[0];
  if (!target || !target.properties || !target.properties.title) {
    throw new Error("追記先のシートタブを取得できませんでした");
  }

  const title = target.properties.title;
  const now = new Date(Date.now() + 9 * 3600 * 1000);   // 日本時間（サーバーはUTCで動くため）
  const timestamp = [
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, "0"),
    String(now.getUTCDate()).padStart(2, "0")
  ].join("/") + " " + [
    String(now.getUTCHours()).padStart(2, "0"),
    String(now.getUTCMinutes()).padStart(2, "0")
  ].join(":");
  const rows = items.map(item => [
    String(item.category || "").trim(),
    String(item.question || "").trim(),
    String(item.answer || "").trim(),
    String(item.reason || "").trim(),
    timestamp,
    String(params.by || "担当者").trim()
  ]);

  await googleApiPost(
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(spreadsheetId)
      + "/values/" + encodeURIComponent("'" + title.replace(/'/g, "''") + "'")
      + ":append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS",
    ["https://www.googleapis.com/auth/spreadsheets"],
    { majorDimension: "ROWS", values: rows }
  );
  return { spreadsheetId, gid: String(target.properties.sheetId), appended: rows.length };
}

async function appendQaToDoc(params) {
  const docId = String(params.docId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const items = Array.isArray(params.qaItems) ? params.qaItems.slice(0, 50) : [];
  const by = String(params.by || "担当者").trim().slice(0, 80) || "担当者";
  if (!docId) throw new Error("マニュアルを選択してください");
  if (!items.length) throw new Error("追記するQ&Aがありません");

  const docsScope = ["https://www.googleapis.com/auth/documents"];
  const doc = await googleApiGet(
    "https://docs.googleapis.com/v1/documents/" + encodeURIComponent(docId),
    docsScope
  );
  const content = doc.body && doc.body.content;
  const endIndex = content && content.length
    ? (content[content.length - 1].endIndex || content.length)
    : 1;
  const insertIndex = Math.max(1, endIndex - 1);
  const now = new Date(Date.now() + 9 * 3600 * 1000);   // 日本時間（サーバーはUTCで動くため）
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mi = String(now.getUTCMinutes()).padStart(2, "0");
  let text = "\n━━━━━━━━━━━━━━━━━━━━\n";
  text += "【自動抽出Q&A追記 - " + yyyy + "/" + mm + "/" + dd + " " + hh + ":" + mi + " / 担当: " + by + "】\n";

  items.forEach(item => {
    const category = String(item.category || "").trim();
    const question = String(item.question || "").trim();
    const answer = String(item.answer || "").trim();
    const reason = String(item.reason || "").trim();
    if (!question || !answer) return;
    text += "\n" + (category ? "カテゴリ：" + category + "\n" : "");
    text += "Q：" + question + "\n";
    text += "A：" + answer + "\n";
    if (reason) text += "備考：" + reason + "\n";
  });
  text += "\n";

  const requests = [{ insertText: { location: { index: insertIndex }, text } }];
  let searchFrom = insertIndex;
  items.forEach(item => {
    const question = String(item.question || "").trim();
    const answer = String(item.answer || "").trim();
    if (!question || !answer) return;
    const qText = "Q：" + question;
    const aText = "A：" + answer;
    const qStart = text.indexOf(qText, searchFrom - insertIndex);
    const aStart = text.indexOf(aText, searchFrom - insertIndex);
    if (qStart >= 0) {
      const start = insertIndex + qStart;
      requests.push({
        updateTextStyle: {
          range: { startIndex: start, endIndex: start + qText.length },
          fields: "bold",
          textStyle: { bold: true }
        }
      });
      searchFrom = start + qText.length;
    }
    if (aStart >= 0) {
      const start = insertIndex + aStart;
      requests.push({
        updateParagraphStyle: {
          range: { startIndex: start, endIndex: start + aText.length },
          paragraphStyle: { indentStart: { magnitude: 36, unit: "PT" } },
          fields: "indentStart"
        }
      });
    }
  });
  await googleApiPost(
    "https://docs.googleapis.com/v1/documents/" + encodeURIComponent(docId) + ":batchUpdate",
    docsScope,
    { requests }
  );

  cacheRemove("manual:doc:" + docId);
  return { ok: true, appended: items.filter(item => item.question && item.answer).length };
}

function onlyIds(ids) {
  return (Array.isArray(ids) ? ids : []).map(String).filter(id => /^\d+$/.test(id));
}

// 並べて少しずつ実行
async function inChunks(list, size, fn) {
  const out = [];
  for (let s = 0; s < list.length; s += size) {
    out.push(...await Promise.all(list.slice(s, s + size).map(fn)));
  }
  return out;
}

// JSONで保存するサーバー用データ
async function loadJsonDoc(id, fallback) {
  const snap = await db.collection("cw_server").doc(id).get();
  if (!snap.exists) return fallback;
  try { return JSON.parse(snap.get("json") || "null") ?? fallback; } catch (e) { return fallback; }
}
async function saveJsonDoc(id, obj) {
  await db.collection("cw_server").doc(id).set({ json: JSON.stringify(obj), updatedAt: nowSec() });
}

function getChatworkToken(account) {
  const s = ACCOUNTS[account];
  if (!s) throw new Error("アカウントの指定が正しくありません: " + account);
  const token = s.value();
  if (!token) throw new Error("Chatworkのトークンが登録されていません: " + account);
  return token;
}

// ==============================
// 入口
// ==============================
exports.api = onRequest(
  { region: REGION, cors: true, secrets: [...ALL_SECRETS, DAILY_API_KEY], timeoutSeconds: 300, memory: "512MiB" },
  async (req, res) => {
    let p = {};
    try {
      if (req.method === "GET") p = req.query || {};
      else if (typeof req.body === "string") p = JSON.parse(req.body || "{}");
      else if (req.body && Object.keys(req.body).length) p = req.body;
      else p = JSON.parse((req.rawBody && req.rawBody.toString("utf8")) || "{}");
    } catch (e) {
      res.json({ status: "error", message: "リクエストの形式が正しくありません" });
      return;
    }
    res.json(await handleRequest(p));
  }
);

async function handleRequest(p) {
  try {
    // 撮影オプション一覧アプリ（倉庫用）：倉庫用パスワードで、加入セラーの一覧だけ見られる
    if (p.action === "get_option_list") {
      const pass = String(process.env.OPTION_VIEW_PASS || "");
      if (!pass) return { status: "error", message: "OPTION_VIEW_PASS（倉庫用パスワード）が設定されていません" };
      if (String(p.pass || "") !== pass && p.secret !== APP_SECRET.value()) {
        return { status: "error", code: "auth", message: "パスワードが違います" };
      }
      const r = await getOptionList(p.label, !!p.fresh);
      r.status = "success";
      return r;
    }

    const secret = APP_SECRET.value();
    if (!secret) return { status: "error", message: "APP_SECRET が登録されていません" };
    if (p.secret !== secret) return { status: "error", code: "auth", message: "認証エラー：合言葉が違います" };

    const action = p.action;
    let result;

    if (action === "ping") {
      result = {};
    } else if (action === "mark_amazon_bag_ordered") {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || "")) ? String(p.date) : todayJst();
      const checked = (await autoCheckChecklist(date, AMAZON_BAG_CHECK, "gmail_amazon_bag")).ok;
      result = { date, checked };
    } else if (action === "get_fb_token") {
      result = await getFirebaseToken(p);
    } else if (action === "get_seller_info") {
      result = await getSellerInfoByChatworkId(p.chatwork_id);
    } else if (action === "generate_ai_reply") {
      result = await generateAiReply(p);
    } else if (action === "list_manuals") {
      result = { manuals: await listManuals(p.fresh === true || p.fresh === "true") };
    } else if (action === "generate_manual_draft") {
      result = await generateManualDraft(p);
    } else if (action === "get_manual_content") {
      result = await getManualContent(p);
    } else if (action === "append_qa_to_sheet") {
      result = await appendQaToSheet(p);
    } else if (action === "append_qa_to_doc") {
      result = await appendQaToDoc(p);
    } else if (action === "get_ai_config") {
      result = await getAiConfigForEdit();
    } else if (action === "save_ai_config") {
      result = await saveAiConfig(p);
    } else if (action === "suggest_ai_rules" || action === "extract_qa_candidates") {
      result = await extractQaCandidates(p);
    } else if (action === "get_prompt_templates") {
      result = { items: await getPromptTemplates() };
    } else if (action === "save_prompt_template") {
      result = await savePromptTemplate(p.item);
    } else if (action === "delete_prompt_template") {
      result = await deletePromptTemplate(p.id);
    } else if (action === "import_prompt_templates") {
      result = await importPromptTemplates(p.items);
    } else if (action === "get_room_note") {
      result = await getRoomNote(p.room_id);
    } else if (action === "save_room_note") {
      result = await saveRoomNote(p);
    } else if (action === "save_shipments") {
      result = await saveShipments(p);
    } else if (action === "find_shipments") {
      result = await findShipments(p.q);
    } else if (action === "us_request") {
      result = await createUsRequest(p);
    } else if (action === "extract_shipments") {
      result = await extractShipments(p);
    } else if (action === "matomaru_request") {
      result = await createMatomaruRequests(p);
    } else if (action === "get_questions") {
      result = await getQuestions();
    } else if (action === "close_question") {
      result = await closeQuestion(p.account, p.room_id, p.no);
    } else if (p.account === LINE_ACC) {
      result = await handleLineAction(action, p);
    } else {
      const token = getChatworkToken(p.account);
      if (action === "get_unread_bundle") {
        result = await getUnreadBundle(token, p.account);
      } else if (action === "get_todo_bundle") {
        result = await getTodoBundle(token, p);
      } else if (action === "set_option_override") {
        result = await setOptionOverride(p);
      } else if (action === "get_option_sellers") {
        result = await getOptionSellers(token, p.label);
      } else if (action === "get_later_bundle") {
        result = await getLaterBundle(token, p.account);
      } else if (action === "get_later") {
        result = { later: await getLater(p.account) };
      } else if (action === "set_later") {
        result = { later: await setLater(p.account, p.room_ids, p.on !== false) };
      } else if (action === "get_latest_messages") {
        result = { latest: await fetchLatest(token, p.room_ids) };
      } else if (action === "get_members") {
        result = { members: await getMembersCached(token, p.room_id) };
      } else if (action === "fix_triage") {
        result = await fixTriage(p);
      } else if (action === "fix_who") {
        result = await fixWho(p);
      } else if (action === "log_who") {
        await logWho(p.account, p.room_id, p.who, p.text, "discord");
        result = { ok: true };
      } else if (action === "mark_read_batch") {
        result = await markReadBatch(token, p.room_ids);
      } else if (action === "get_rooms") {
        result = { rooms: slimRooms(await cw(token, "get", "/rooms")) };
      } else if (action === "summarize_room") {
        result = await summarizeRoom(token, p);
      } else if (action === "get_room_data") {
        result = await getChatworkRoomData(token, p.room_id, p.account);
      } else if (action === "get_room_file") {
        result = { file: await cw(token, "get", "/rooms/" + safeRid(p.room_id) + "/files/" + String(p.file_id).replace(/[^0-9]/g, "") + "?create_download_url=1") };
      } else if (action === "send_message") {
        result = await sendChatworkMessage(token, p.room_id, p.body);
        await markSentFromCockpit(p.room_id, p.body);
        if (p.done) {
          // 渡辺さんに聞かずに返して完了した要確認 →「スタッフで対応できた例」として記録
          try { await logStaffAnswered(p.account, p.room_id, p.learn_text); } catch (e) { console.error(e); }
          await clearAnsweredQuestion(p.account, p.room_id);
          // 送信と同時に「既読」＋「後で対応から外す」
          try { await markChatworkRead(token, p.room_id, null); } catch (e) {}
          result.later = await setLater(p.account, [p.room_id], false);
        }
      } else if (action === "create_support_call") {
        result = await createSupportCall(token, p.room_id, p.send !== false);
      } else if (action === "get_reply_refs") {
        result = await getReplyRefs(token, p.refs);
      } else if (action === "ask_question") {
        result = await askQuestion(token, p);
      } else if (action === "sync_now") {
        result = await syncNow(p.account, token);
      } else if (action === "get_me") {
        const cfg = await getAiConfig();
        result = {
          me_id: await getMeId(p.account, token),
          owner_ids: (await getOwnerIds()).concat(envIds("BOT_ACCOUNT_IDS")),   // ラクロジスタッフ・松下のアカウント（＋チャットボット：社内ルームで自社扱いにするため）
          my_ids: await getMyIds(),         // 自社の発言の色分け用（STAFF_ACCOUNT_IDS も含む）
          internal_room_ids: Array.from(new Set(String(cfg.internalRoomIds || "").split(/[,、\s]+/).filter(x => /^\d+$/.test(x))
            .concat(await getAutoInternal(p.account)))),
          quick_links: String(cfg.quickLinks || "")
        };
      } else if (action === "edit_message") {
        result = await editChatworkMessage(token, p.room_id, p.message_id, p.body);
        await refreshRoomMsgDoc(p.account, token, p.room_id);
      } else if (action === "delete_message") {
        result = await deleteChatworkMessage(token, p.room_id, p.message_id);
        await refreshRoomMsgDoc(p.account, token, p.room_id);
      } else if (action === "mark_read") {
        result = await markChatworkRead(token, p.room_id, p.last_chat_id);
        await clearAnsweredQuestion(p.account, p.room_id);
      } else if (action === "upload_file") {
        result = await uploadChatworkFile(token, p.room_id, p.file_data, p.file_name, p.mime_type, p.message);
        if (p.message) await markSentFromCockpit(p.room_id, p.message);
        if (p.done) {
          // 渡辺さんに聞かずに返して完了した要確認 →「スタッフで対応できた例」として記録
          try { await logStaffAnswered(p.account, p.room_id, p.learn_text); } catch (e) { console.error(e); }
          await clearAnsweredQuestion(p.account, p.room_id);
          try { await markChatworkRead(token, p.room_id, null); } catch (e) {}
          result.later = await setLater(p.account, [p.room_id], false);
        }
      } else {
        throw new Error("不明なアクションです: " + action);
      }
    }

    result.status = "success";
    return result;
  } catch (err) {
    console.error(err);
    return { status: "error", message: err.message };
  }
}

function safeRid(id) {
  const rid = String(id || "").replace(/[^0-9]/g, "");
  if (!rid) throw new Error("room_id がありません");
  return rid;
}

// ==============================
// Chatwork API
// ==============================
const CW_BASE = "https://api.chatwork.com/v2";

async function cwRaw(token, method, path, payload) {
  const opt = { method: method.toUpperCase(), headers: { "X-ChatWorkToken": token } };
  if (payload) {
    opt.headers["Content-Type"] = "application/x-www-form-urlencoded";
    opt.body = new URLSearchParams(payload).toString();
  } else if (opt.method === "PUT" || opt.method === "POST") {
    opt.headers["Content-Type"] = "application/x-www-form-urlencoded";
    opt.body = "";
  }
  return fetch(CW_BASE + path, opt);
}

// エラー時は理由を返す
async function cw(token, method, path, payload) {
  const res = await cwRaw(token, method, path, payload);
  if (res.status === 204) return null;
  const text = await res.text();
  if (res.status < 200 || res.status >= 300) throw new Error("Chatwork API エラー (" + res.status + "): " + text);
  return text ? JSON.parse(text) : null;
}

function slimRooms(rooms) {
  return (Array.isArray(rooms) ? rooms : []).map(r => ({
    room_id: r.room_id, name: r.name, unread_num: r.unread_num, last_update_time: r.last_update_time
  }));
}

// ルームの最新メッセージ（失敗しても止めない）
async function fetchMessages(token, rid) {
  try {
    const res = await cwRaw(token, "get", "/rooms/" + rid + "/messages?force=1");
    if (res.status === 204) return { code: 204, msgs: [] };
    if (res.status !== 200) return { code: res.status, msgs: null };
    const arr = JSON.parse(await res.text());
    return { code: 200, msgs: Array.isArray(arr) ? arr : [] };
  } catch (e) {
    return { code: 0, msgs: null };
  }
}

// 未読ルーム一覧 ＋ 各ルームの最新メッセージ
async function getUnreadBundle(token, account) {
  const rooms = slimRooms(await cw(token, "get", "/rooms"));
  const unreadIds = rooms.filter(r => Number(r.unread_num || 0) > 0).map(r => String(r.room_id));
  const [latest, myIds, later] = await Promise.all([fetchLatest(token, unreadIds), getMyIds(), getLater(account)]);
  return { rooms, latest, my_ids: myIds, later };
}

// 「後で対応」タブ用
async function getLaterBundle(token, account) {
  const later = await getLater(account);
  const rooms = slimRooms(await cw(token, "get", "/rooms"));
  const [latest, myIds] = await Promise.all([fetchLatest(token, later), getMyIds()]);
  return { rooms, later, latest, my_ids: myIds };
}

// 自社アカウントのID（「返信済み？」表示用）
// ラクロジスタッフ・松下のアカウントID（トークンの持ち主）
async function getOwnerIds() {
  const hit = cacheGet("owner_ids");
  if (hit) return hit;
  const ids = [];
  for (const acc of Object.keys(ACCOUNTS)) {
    const token = ACCOUNTS[acc].value();
    if (!token) continue;
    try {
      const me = await cw(token, "get", "/me");
      if (me && me.account_id) ids.push(String(me.account_id));
    } catch (e) {}
  }
  cachePut("owner_ids", ids, 21600);
  return ids;
}

const envIds = name => String(process.env[name] || "").split(/[,、\s]+/).filter(x => /^\d+$/.test(x));

async function getMyIds() {
  const hit = cacheGet("my_ids");
  if (hit) return hit;
  const ids = (await getOwnerIds()).concat(envIds("STAFF_ACCOUNT_IDS"));
  cachePut("my_ids", ids, 21600);
  return ids;
}

// Chatworkで直接送った返信を記録する対象（ラクロジスタッフ・松下・LEARN_ACCOUNT_IDS）
async function getLearnIds() {
  return (await getOwnerIds()).concat(envIds("LEARN_ACCOUNT_IDS"));
}

// ==============================
// スタッフだけのルーム（自動で社内ルーム扱い）
//   ルームのメンバーが、自社アカウント（ラクロジスタッフ・松下）と STAFF_ACCOUNT_IDS の人だけで、
//   STAFF_ACCOUNT_IDS の人が1人以上いるルームは、⚙️の社内ルームに入れていなくても社内ルームとして扱う
//   → スタッフの発言が「相手からの連絡」になり、要対応に出る・返信先に選べる
//   見つけたルームは cw_server/auto_internal_{アカウント} に保存（画面にも渡す）
// ==============================
const autoInternalMem = {};
async function getAutoInternal(account) {
  if (!ACCOUNTS[account]) return [];
  const hit = autoInternalMem[account];
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.list;
  const list = await loadJsonDoc("auto_internal_" + account, []);
  const out = Array.isArray(list) ? list.map(String) : [];
  autoInternalMem[account] = { list: out, at: Date.now() };
  return out;
}
async function saveAutoInternal(account, list) {
  const sorted = Array.from(new Set(list.map(String))).sort();
  const cur = autoInternalMem[account];
  if (cur && JSON.stringify(cur.list.slice().sort()) === JSON.stringify(sorted)) { cur.at = Date.now(); return; }
  await saveJsonDoc("auto_internal_" + account, sorted);
  autoInternalMem[account] = { list: sorted, at: Date.now() };
}
// メンバーがスタッフだけのルームか（メンバーが取れない時は null＝判断しない）
async function isStaffOnlyRoom(token, rid, myIds) {
  const staff = envIds("STAFF_ACCOUNT_IDS");
  if (!staff.length) return false;
  let members;
  try { members = await getMembersCached(token, rid); } catch (e) { return null; }
  if (!Array.isArray(members) || members.length < 2) return false;
  const ids = members.map(m => String(m.account_id));
  // チャットボット（BOT_ACCOUNT_IDS）は、いないものとして調べる
  const bots = envIds("BOT_ACCOUNT_IDS");
  const people = ids.filter(id => bots.indexOf(id) === -1);
  return people.every(id => myIds.indexOf(id) !== -1) && people.some(id => staff.indexOf(id) !== -1);
}

// 「後で対応」リスト（スタッフ全員で共有。アカウントごと）
function laterDocId(account) {
  if (!ACCOUNTS[account] && account !== LINE_ACC) throw new Error("アカウントの指定が正しくありません: " + account);
  return "later_" + account;
}
async function getLater(account) {
  const arr = await loadJsonDoc(laterDocId(account), []);
  return Array.isArray(arr) ? arr.map(String) : [];
}
async function setLater(account, roomIds, on) {
  const ref = db.collection("cw_server").doc(laterDocId(account));
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    let list = [];
    try { list = (JSON.parse((snap.exists && snap.get("json")) || "[]") || []).map(String); } catch (e) {}
    onlyIds(roomIds).forEach(id => {
      const i = list.indexOf(id);
      if (on && i === -1) list.push(id);
      if (!on && i > -1) list.splice(i, 1);
    });
    tx.set(ref, { json: JSON.stringify(list), updatedAt: nowSec() });
    return list;
  });
}

// 指定ルームの最新メッセージ（最大5件）
const LATEST_COUNT = 5;
async function fetchLatest(token, roomIds) {
  const ids = onlyIds(roomIds);
  const latest = {};
  await inChunks(ids, 25, async id => {
    const r = await fetchMessages(token, id);
    if (r.code === 204) latest[id] = { messages: [] };
    else if (r.msgs === null) latest[id] = { error: "取得失敗 (" + r.code + ")" };
    else latest[id] = { messages: r.msgs.slice(-LATEST_COUNT) };
  });
  return latest;
}

// 複数ルームをまとめて既読
async function markReadBatch(token, roomIds) {
  let ok = 0, ng = 0;
  await inChunks(onlyIds(roomIds), 25, async id => {
    try {
      const res = await cwRaw(token, "put", "/rooms/" + id + "/messages/read");
      if (res.status === 200 || res.status === 204) ok++; else ng++;
    } catch (e) { ng++; }
  });
  return { ok, ng };
}

// ルームメンバーは6時間キャッシュ
async function getMembersCached(token, roomId) {
  const rid = String(roomId || "").replace(/[^0-9]/g, "");
  if (!rid) return [];
  const key = "members_" + rid;
  const hit = cacheGet(key);
  if (hit) return hit;
  const members = (await cw(token, "get", "/rooms/" + rid + "/members")) || [];
  const slim = members.map(m => ({ account_id: m.account_id, name: m.name }));
  cachePut(key, slim, 21600);
  return slim;
}

async function getChatworkRoomData(token, roomId, account) {
  const rid = safeRid(roomId);
  const messages = await cw(token, "get", "/rooms/" + rid + "/messages?force=1");
  let members = [];
  try { members = await getMembersCached(token, rid); } catch (e) { members = []; }
  const myIds = await getMyIds();
  // スタッフだけのルームか（ルームを開いた時にも調べる。しばらく動きのないルームは同期で調べないため）
  let internal = false;
  try {
    const cfg = await getAiConfig();
    internal = isInternalRoom(rid, cfg);
    if (!internal && ACCOUNTS[account]) {
      const auto = await getAutoInternal(account);
      const staffOnly = await isStaffOnlyRoom(token, rid, myIds);
      internal = staffOnly === true || (staffOnly === null && auto.indexOf(rid) !== -1);
      if (staffOnly === true && auto.indexOf(rid) === -1) await saveAutoInternal(account, auto.concat([rid]));
      if (staffOnly === false && auto.indexOf(rid) !== -1) await saveAutoInternal(account, auto.filter(x => x !== rid));
    }
  } catch (e) {
    console.error("社内ルームかどうか調べられませんでした: " + e.message);
  }
  return {
    messages: Array.isArray(messages) ? messages : [],
    members: Array.isArray(members) ? members : [],
    my_ids: myIds,
    internal
  };
}

async function sendChatworkMessage(token, roomId, body) {
  if (!body) throw new Error("送信する本文が空です");
  await cw(token, "post", "/rooms/" + safeRid(roomId) + "/messages", { body: body, self_unread: "0" });
  return { success: true };
}

// ==============================
// 画面共有通話（Daily.co）
//   ルームを作って、セラー様のChatworkルームにURL付きの案内を送る
//   ルームは1時間で期限切れ（期限が来たら通話も終了）。セラー様は登録不要でURLから参加できる
// ==============================
const SUPPORT_CALL_MINUTES = 60;

async function createSupportCall(token, roomId, send) {
  const rid = safeRid(roomId);
  const key = DAILY_API_KEY.value();
  if (!key) throw new Error("DAILY_API_KEY が登録されていません");

  const res = await fetch("https://api.daily.co/v1/rooms", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      privacy: "public",
      properties: {
        exp: nowSec() + SUPPORT_CALL_MINUTES * 60,
        eject_at_room_exp: true,
        enable_screenshare: true,
        enable_prejoin_ui: true
      }
    })
  });
  const text = await res.text();
  if (res.status < 200 || res.status >= 300) throw new Error("通話ルームの作成に失敗しました (" + res.status + "): " + text);
  const url = JSON.parse(text).url;

  let posted = false;
  if (send) {
    const body =
      "いつもお世話になっております。\n\n"
      + "通話のご案内です。\n"
      + "下記URLを開き、お名前を入力して「Join」を押してください。\n"
      + "（アプリのインストールや登録は不要です。カメラ・マイクの許可が出たら「許可」を押してください）\n\n"
      + url + "\n\n"
      + "※画面を共有いただく場合は、パソコンからご参加のうえ、画面下の「画面共有（Share）」を押してください。\n"
      + "※背景を変更したい場合は、「Effects」から選んでください。\n"
      + "※URLの有効期限は" + SUPPORT_CALL_MINUTES + "分です。";
    await sendChatworkMessage(token, rid, body);
    try { await markSentFromCockpit(rid, body); } catch (e) { console.error(e); }
    posted = true;
  }
  return { url, posted };
}

// このアカウント自身のID（自分のメッセージだけ編集・削除できるため）
// 自社の人からでも、このアカウント宛て（[To:]・返信・タスクの担当）なら「依頼」として要対応に出す
function isRequestToMe(m, meId) {
  if (!meId || !m) return false;
  if (String(m.account && m.account.account_id) === String(meId)) return false;
  const b = String(m.body || "");
  return b.indexOf("[To:" + meId + "]") !== -1 || b.indexOf("[rp aid=" + meId + " ") !== -1 || b.indexOf("[task aid=" + meId + " ") !== -1;
}

// 自社スタッフからの、まだ対応していない依頼を拾う
//   依頼：自社の人が、このアカウント宛て（[To:]・返信・タスク）に書いたもの。社内ルームでは宛先がなくても依頼とみなす
//   依頼のあとに、本人の追記やほかのスタッフ・ボットの発言が続いても、依頼は残す（最後が自社の発言だと要対応から消えていたため）
//   このアカウントが発言したら（または依頼した本人以外の自社アカウントが発言したら）対応したとみなす
//   戻り値 reqs：未対応の依頼 / tail：依頼と、そのあとに続いた自社の発言のID（仕分けでは「未返信」として読む）
function findStaffRequests(msgs, o) {
  let reqs = [], tail = new Set();
  if (!o.meId) return { reqs, tail };
  const me = String(o.meId);
  (msgs || []).forEach(m => {
    const id = String((m.account && m.account.account_id) || "");
    const mid = String(m.message_id);
    const bot = o.botIds.indexOf(id) !== -1;
    const own = !bot && o.myIds.indexOf(id) !== -1;
    const owner = !bot && o.ownerIds.indexOf(id) !== -1;
    if (id === me) { reqs = []; tail = new Set(); return; }
    const taskDone = /\[dtext:task_done\]/.test(String(m.body || ""));   // タスク完了のお知らせは依頼ではない
    if (own && !taskDone && (isRequestToMe(m, me) || (o.internal && !owner))) { reqs.push(m); tail.add(mid); return; }
    if (!reqs.length || !(own || bot)) return;
    if (owner && !reqs.some(r => String(r.account.account_id) === id)) { reqs = []; tail = new Set(); return; }
    tail.add(mid);
  });
  return { reqs, tail };
}
// 依頼・質問の言い回しがあるか（「よろしくお願いします」だけの挨拶は除く）
function looksLikeAsk(body) {
  const t = stripTags(String(body || "")).replace(/(どうぞ|何卒)?(よろしく|宜しく)お?(願|ねが)い(いた|致)?(し|申し上げ)ます/g, "");
  return /お願い|おねがい|ください|下さい|[?？]|ですか|ますか|でしょうか|もらえ|いただけ|頂け|ほしい|欲しい|(し|い|っ)といて|しておいて/.test(t)
    || /\[task aid=/.test(String(body || ""));
}

async function getMeId(account, token) {
  const key = "me_id_" + account;
  const hit = cacheGet(key);
  if (hit) return hit;
  const me = await cw(token, "get", "/me");
  const id = String((me && me.account_id) || "");
  if (id) cachePut(key, id, 21600);
  return id;
}

const safeMid = id => {
  const mid = String(id || "").replace(/[^0-9]/g, "");
  if (!mid) throw new Error("message_id がありません");
  return mid;
};

// メッセージの編集（このアカウントが送ったものだけ）
async function editChatworkMessage(token, roomId, messageId, body) {
  if (!body || !String(body).trim()) throw new Error("本文が空です");
  await cw(token, "put", "/rooms/" + safeRid(roomId) + "/messages/" + safeMid(messageId), { body: String(body) });
  return { success: true };
}

// メッセージの削除（このアカウントが送ったものだけ）
async function deleteChatworkMessage(token, roomId, messageId) {
  await cw(token, "delete", "/rooms/" + safeRid(roomId) + "/messages/" + safeMid(messageId));
  return { success: true };
}

async function markChatworkRead(token, roomId, messageId) {
  const payload = {};
  if (messageId) payload.message_id = String(messageId);
  await cw(token, "put", "/rooms/" + safeRid(roomId) + "/messages/read", payload);
  return { success: true };
}

// ファイル送信（message があれば、ファイルと一緒に本文も送る）
async function uploadChatworkFile(token, roomId, fileData, fileName, mimeType, message) {
  if (!fileData) throw new Error("ファイルが空です");
  const buf = Buffer.from(String(fileData), "base64");
  if (buf.length > 5 * 1024 * 1024) throw new Error("Chatworkに送れるファイルは5MBまでです");
  const form = new FormData();
  form.append("file", new Blob([buf], { type: mimeType || "application/octet-stream" }), fileName || "file");
  if (message) form.append("message", String(message));
  const res = await fetch(CW_BASE + "/rooms/" + safeRid(roomId) + "/files", {
    method: "POST", headers: { "X-ChatWorkToken": token }, body: form
  });
  if (res.status < 200 || res.status >= 300) throw new Error("Chatwork API エラー (" + res.status + "): " + await res.text());
  return { success: true };
}

// ==============================
// AIの文章ルール（初期値）
//   実際に使うのは Firestore の cw_config/ai_prompt。空の項目だけ、ここの初期値を使う
// ==============================
const DEFAULT_INTERNAL_ROOM_IDS = "380072256"; // 渡辺大輔

// 番号からほかのサイトを開くリンク（1行に「名前|URL|種類」。URLの {番号} は番号に置き換わる。{番号} がなければ番号をコピーして開く）
//   種類：追跡 / Amazon / Shopee / 注文 / すべて
const DEFAULT_QUICK_LINKS = "ヤマト追跡|https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01={番号}|追跡\n佐川追跡|https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo={番号}|追跡\n日本郵便追跡|https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1={番号}&locale=ja|追跡\nRobot-in（ri20）|https://ri20.robot-in.com/paas/admin/|すべて\nRobot-in（ri14）|https://ri14.robot-in.com/paas/admin/|すべて\n越境代行（magitech）|https://crossborder-auto.magitech-tool-lab.com/orders/daiko/|すべて\nサイバーロジ WMS|https://wms.cyber-logi.com/login.html|すべて\nzaico|https://web.zaico.co.jp/|すべて\nヤマト ビジネスメンバーズ|https://bmypage.kuronekoyamato.co.jp/bmypage/servlet/jp.co.kuronekoyamato.wur.hmp.servlet.user.HMPLGI0010JspServlet|追跡\n佐川 e-サービス|https://www.e-service.sagawa-exp.co.jp/|追跡\n";

const DEFAULT_RULES_COMMON =
  "【追加ルール】\n"
  + "・指示やチャットにない事実（日付・数量・理由・約束など）は書かない\n";

const DEFAULT_RULES_EXTERNAL =
  "・こちらから新しく連絡する時は、1行目を「いつもお世話になっております。」にする\n";

const DEFAULT_RULES_INTERNAL =
  "・社内メンバーとのやり取りなので、短く簡潔に。「いつもお世話になっております。」は付けない\n";

function aiDefaults() {
  return {
    common: DEFAULT_RULES_COMMON,
    external: DEFAULT_RULES_EXTERNAL,
    internal: DEFAULT_RULES_INTERNAL,
    internalRoomIds: DEFAULT_INTERNAL_ROOM_IDS,
    questionRoomId: "",   // 空なら社内ルームIDの1つ目
    questionToId: "",
    quickLinks: DEFAULT_QUICK_LINKS
  };
}

const AI_CONFIG_FIELDS = ["common", "external", "internal", "internalRoomIds", "questionRoomId", "questionToId", "quickLinks"];
const AI_CONFIG_REF = () => db.collection("cw_config").doc("ai_prompt");

// Firestoreに保存されている内容（1分キャッシュ）
async function loadAiConfigRaw(fresh, ttlSec) {
  if (!fresh) {
    const hit = cacheGet("ai_config");
    if (hit) return hit;
  }
  try {
    const snap = await AI_CONFIG_REF().get();
    const raw = snap.exists ? snap.data() : {};
    cachePut("ai_config", raw, ttlSec || 60);
    return raw;
  } catch (e) {
    console.error("AIルールの読み込みに失敗（初期値で動きます）: " + e.message);
    return {};
  }
}

async function getAiConfig(ttlSec) {
  const raw = await loadAiConfigRaw(false, ttlSec);
  const def = aiDefaults();
  const cfg = {};
  AI_CONFIG_FIELDS.forEach(k => { cfg[k] = (raw[k] && String(raw[k]).trim()) ? String(raw[k]) : def[k]; });
  return cfg;
}

// 各ルールの末尾に空行をそろえる
const block = s => String(s || "").replace(/\s+$/, "") + "\n\n";

// ==============================
// 返信フォーマット規定（問い合わせ資料シートの「返信フォーマット規定」タブ）
//   ※ Q&Aマスタは返信作成では参照しない（2026年12月〜。返信の多くは資料に答えがなく、担当者の指示で書く方が合うため）
// ==============================
const REPLY_FORMAT_TITLE = "返信フォーマット規定";

async function getReplyFormat() {
  const cacheKey = "reply_format:" + REPLY_SPREADSHEET_ID;
  const cached = cacheGet(cacheKey);
  if (cached) return cached.text;

  const data = await googleApiGet(
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(REPLY_SPREADSHEET_ID)
      + "/values/" + encodeURIComponent("'" + REPLY_FORMAT_TITLE + "'")
      + "?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE",
    [GOOGLE_SHEETS_SCOPE]
  );
  const rows = Array.isArray(data.values) ? data.values : [];
  const cell = v => String(v == null ? "" : v).trim();
  // 見出し行（「ルール詳細」がある行）を探して、その下を読む
  const h = rows.findIndex(r => (r || []).some(c => cell(c) === "ルール詳細"));
  let text = "";
  if (h !== -1) {
    const nameCol = rows[h].findIndex(c => cell(c) === "項目名");
    const detailCol = rows[h].findIndex(c => cell(c) === "ルール詳細");
    text = rows.slice(h + 1).map(r => {
      const name = nameCol === -1 ? "" : cell((r || [])[nameCol]);
      const detail = cell((r || [])[detailCol]);
      return detail ? "・" + (name ? name + "：" : "") + detail : "";
    }).filter(Boolean).join("\n");
  }
  cachePut(cacheKey, { text }, 1800);   // 30分キャッシュ（シートを直したら最大30分で反映）
  return text;
}

function isInternalRoom(roomId, cfg) {
  const rid = String(roomId || "");
  if (!rid) return false;
  return String(cfg.internalRoomIds || "").split(/[,、\s]+/).filter(x => /^\d+$/.test(x)).indexOf(rid) !== -1;
}

async function getAiConfigForEdit() {
  const raw = await loadAiConfigRaw(true);
  return {
    saved: {
      common: raw.common || "", external: raw.external || "",
      internal: raw.internal || "", internalRoomIds: raw.internalRoomIds || "",
      questionRoomId: raw.questionRoomId || "", questionToId: raw.questionToId || "",
      quickLinks: raw.quickLinks || ""
    },
    defaults: aiDefaults(),
    updatedBy: raw.updatedBy || "",
    updatedAt: raw.updatedAt || 0
  };
}

// 保存（前の内容は cw_config_history に残す）
async function saveAiConfig(p) {
  const data = {};
  AI_CONFIG_FIELDS.forEach(k => {
    const v = String(p[k] === undefined || p[k] === null ? "" : p[k]);
    if (v.length > 20000) throw new Error("ルールが長すぎます（1項目20,000文字まで）");
    data[k] = v;
  });
  data.internalRoomIds = data.internalRoomIds.split(/[,、\s]+/).filter(x => /^\d+$/.test(x)).join(",");
  data.questionRoomId = data.questionRoomId.replace(/[^0-9]/g, "");
  data.questionToId = data.questionToId.replace(/[^0-9]/g, "");
  data.updatedBy = String(p.by || "").slice(0, 40);
  data.updatedAt = nowSec();

  await db.runTransaction(async tx => {
    const snap = await tx.get(AI_CONFIG_REF());
    if (snap.exists) {
      const prev = Object.assign({}, snap.data(), { replacedAt: data.updatedAt, replacedBy: data.updatedBy });
      tx.set(db.collection("cw_config_history").doc(data.updatedAt + "_" + crypto.randomUUID().slice(0, 8)), prev);
    }
    tx.set(AI_CONFIG_REF(), data);
  });
  cacheRemove("ai_config");
  return { ok: true, updatedAt: data.updatedAt };
}

// ==============================
// OpenAI（ChatGPT）
//   opt.system … AIの役割・文章ルール（土台になる指示）
//   opt.json   … JSONで返してほしいとき true
//   opt.timeoutMs … 1回あたりの待ち時間の上限（同期の中で使う時に指定）
//   opt.tries     … やり直しを含めた回数（初期値3）
// ==============================
async function callAI(prompt, opt = {}) {
  const apiKey = OPENAI_API_KEY.value();
  if (!apiKey) throw new Error("OPENAI_API_KEY が登録されていません");
  const messages = [];
  if (opt.system) messages.push({ role: "system", content: opt.system });
  messages.push({ role: "user", content: prompt });
  const reqBody = { model: opt.model || OPENAI_MODEL, messages };
  if (opt.json) reqBody.response_format = { type: "json_object" };

  // 混雑時（429/500/502/503）や空の結果のときは、少し待って最大2回までやり直す
  let lastReason = "";
  const tries = opt.tries || 3;
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt > 0) await sleep(1500 * attempt);
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + apiKey },
      body: JSON.stringify(reqBody),
      signal: opt.timeoutMs ? AbortSignal.timeout(opt.timeoutMs) : undefined
    });
    const text = await res.text();
    if (res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503) {
      lastReason = "AIが混み合っています (" + res.status + ")";
      continue;
    }
    if (res.status !== 200) throw new Error("OpenAI API エラー (" + res.status + "): " + text);

    const data = JSON.parse(text);
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    const out = msg && typeof msg.content === "string" ? msg.content.trim() : "";
    if (out) return out;

    if (msg && msg.refusal) { lastReason = "AIが作成を断りました (" + msg.refusal + ")"; break; }
    lastReason = "結果が空でした (" + ((data.choices && data.choices[0] && data.choices[0].finish_reason) || "理由不明") + ")";
  }
  throw new Error("AIの文章を作成できませんでした：" + lastReason);
}

// 文章の基本（画面の⚙️では変えられない固定部分）
//   ルールを増やしすぎると、軽いモデルは文章が硬く・雑になりやすいので、最小限にしている
//   社内ルームでは「取引先向けの丁寧な敬語」にすると社内ルール（短く簡潔に）とぶつかるので分ける
const KEEP_FACTS = "URL・番号・金額・日付が書かれているときは、省略せず正確にそのまま入れてください。\n\n";
const aiBaseNote = internal => internal
  ? "【指示】は担当者の走り書きのメモです。そのまま写さず、意味をくみ取って、社内メンバー向けの短く分かりやすい文章に整えてください。" + KEEP_FACTS
  : "【指示】は担当者の走り書きのメモです。そのまま写さず、意味をくみ取って、取引先に送る丁寧なビジネス敬語の文章に整えてください。" + KEEP_FACTS;

const TRIAGE_JA = { none: "返信不要", easy: "すぐ返せる", check: "要確認",
  order: "依頼", trouble: "トラブル", ship: "出荷・追跡", bill: "請求・料金", system: "システム", shopee: "Shopee連携", medicarry: "Medicarry", other: "その他" };

// ルームの仕分け・確認ポイント・渡辺さんの回答を集める（返信作成の材料）
async function roomFacts(account, roomId) {
  const out = { cat: "", sub: "", point: "", answers: [] };
  const rid = String(roomId || "").replace(/[^0-9]/g, "");
  if (!rid || (!ACCOUNTS[account] && account !== LINE_ACC)) return out;
  try {
    const [rs, ms] = await Promise.all([
      db.collection("cw_rooms").doc(account + "_" + rid).get(),
      db.collection(msgCollection()).doc(account + "_" + rid).get()
    ]);
    if (rs.exists) {
      const d = rs.data();
      if (d.triage && (d.lastMine || String(d.triageFor || "") === String(d.lastMsgId || ""))) {
        out.cat = d.triage;
        out.sub = d.triage === "check" ? normSub(d.triageSub) : "";
      }
      const qs = Object.values(d.questions || {});
      if (d.question && d.question.status) qs.push(d.question);
      const seen = {};
      qs.filter(q => q && q.status === "answered" && q.answer).sort((a, b) => (a.answeredAt || 0) - (b.answeredAt || 0))
        .forEach(q => { if (!seen[q.no]) { seen[q.no] = 1; out.answers.push("質問：" + String(q.question || "").slice(0, 200) + "\n回答：" + String(q.answer).slice(0, 600)); } });
    }
    if (ms.exists) out.point = String(ms.get("triagePoint") || "");
  } catch (e) {
    console.error("返信の材料を読めませんでした: " + e.message);
  }
  return out;
}

// 返信案・新規発信の文章を作成
async function generateAiReply(params) {
  const contextText = params.context || "";
  const customPrompt = String(params.custom_prompt || "").trim();
  if (!customPrompt) throw new Error("伝えたいことを一言入れてください");
  const tone = params.tone || "通常";
  const fewShot = String(params.few_shot || "").trim();
  const cfg = await getAiConfig();
  const internal = isInternalRoom(params.room_id, cfg)
    || (await getAutoInternal(params.account)).indexOf(String(params.room_id || "").replace(/[^0-9]/g, "")) !== -1;
  const commonRule = String(cfg.common || "").trim();
  const externalRule = String(cfg.external || "").trim();
  const internalRule = String(cfg.internal || "").trim();
  const rules = block(commonRule + "\n" + String(internal ? internalRule : externalRule).trim());
  const [noteData, facts] = await Promise.all([
    params.room_id ? getRoomNote(params.room_id) : Promise.resolve({ summary: "" }),
    params.mode === "compose" ? Promise.resolve(null) : roomFacts(params.account, params.room_id)
  ]);
  const note = noteData.summary || "";
  const isLine = String(params.account || "") === LINE_ACC;
  const audience = internal ? "社内メンバー向け" : "取引先向け";

  // 返信フォーマット規定（挨拶・空行・漢字表記など）は取引先あての時だけ使う（社内ルールの「挨拶なし・短く」とぶつかるため）
  let formatRules = "";
  if (!internal) {
    try {
      formatRules = await getReplyFormat();
    } catch (e) {
      console.error("返信フォーマット規定を読めませんでした: " + e.message);
    }
  }

  const answerBlock = facts && facts.answers.length
    ? "【このルームの件で、渡辺さん（責任者）が答えた内容】\n" + facts.answers.slice(-3).join("\n\n") + "\n"
      + "返信は、この回答の内容に沿って書いてください（回答の文をそのまま写さず、" + audience + "に整える）。\n\n"
    : "";
  const noteBlock = note
    ? "【このルームの状況（担当者が整理したもの）】\n" + note.trim() + "\n\n"
      + "この状況をふまえ、内容と食い違わない文章にしてください。状況の文をそのまま書き写したり、相手が聞いていないことまで持ち出したりはしないでください。\n\n"
    : "";
  const formatBlock = formatRules ? "【返信フォーマット規定】\n" + formatRules + "\n\n" : "";

  // 役割と文章ルールは system（土台）、今回の指示と会話は user に分けて渡す
  //   → ルールをそのまま書き写したような文章になりにくい
  const system = "あなたは株式会社LOGEX・ラクロジのCS・倉庫管理担当者です。"
    + (internal ? "社内メンバーとの" : "取引先との") + (isLine ? "LINE" : "Chatwork") + "で送るメッセージを作成します。"
    + (internal ? "" : "自然で丁寧、簡潔な日本語にしてください。") + "\n"
    + "宛名・自己紹介、宛先や返信マーク（[To]・[rp]・↩）は書かないでください（宛先はアプリ側で付けます）。\n\n"
    + "【情報の優先順位】内容が食い違うときは、上にあるものを優先する\n"
    + "1. 担当者の指示\n2. このルームで渡辺さんが答えた内容\n3. このルームの状況メモ\n\n"
    + rules
    + formatBlock
    + noteBlock
    + answerBlock
    + "金額・日付・Order ID・個数・追跡番号などは、会話・指示・上の資料に書かれているものだけを使い、推測で書かないでください。わからないことは「確認致します」「ご教示頂けますでしょうか」とします。\n"
    + "出力には前置きや解説を含めず、そのまま送信できる本文のみを出してください。記号（*や#）は使わないでください。";

  let prompt;
  if (params.mode === "compose") {
    prompt = "以下の【指示】の内容を、こちらから相手へ送るチャットメッセージにしてください。\n\n"
      + "【指示】\n" + customPrompt + "\n\n"
      + "トーン調整：" + tone + "\n\n"
      + (fewShot ? "【参考にする過去の返信事例（Few-Shot）】\n" + fewShot + "\n\n" : "")
      + aiBaseNote(internal)
      + "【参考：このルームの最近のやり取り】\n" + (contextText || "なし");
  } else {
    prompt = "以下のチャットで、相手の最後のメッセージに対する返信文を作成してください。\n\n";
    prompt += "トーン調整：" + tone + "\n\n";
    if (fewShot) prompt += "【参考にする過去の返信事例（Few-Shot）】\n" + fewShot + "\n\n";
    prompt += "【指示（返信で伝える内容）】\n" + customPrompt + "\n\n" + aiBaseNote(internal);
    prompt += "【これまでのメッセージ】\n" + contextText;
  }
  return { ai_reply: await callAI(prompt, { system }) };
}

// ==============================
// プロンプト定型文（全員で共有）
//   cw_server/prompt_templates に1つのドキュメントでまとめて保存（一覧を開いた時の読み取りが1回で済むように）
//   保存・削除は1件ずつ反映するので、別の人が同時に編集しても、ほかの定型文は消えない
// ==============================
const PT_MAX_ITEMS = 500;
const PT_MAX_BYTES = 900 * 1024;   // Firestoreの1ドキュメントの上限（1MB）より少し手前
const PT_REF = () => db.collection("cw_server").doc("prompt_templates");
const PT_DEFAULTS = [
  { id: "polite", cat: "書き方", name: "丁寧に返信", text: "丁寧かつ簡潔に返信してください。" },
  { id: "confirm", cat: "書き方", name: "確認して返信", text: "確認できる事実を使い、確認できない点は確認中である旨を丁寧に伝えてください。" },
  { id: "brief", cat: "書き方", name: "簡潔に返信", text: "簡潔に、要点だけを伝えてください。" },
  { id: "apology", cat: "書き方", name: "丁寧にお詫び", text: "相手に迷惑をかけたことを丁寧にお詫びし、次の対応を簡潔に伝えてください。" }
];

function ptItems(snap) {
  if (!snap.exists) return PT_DEFAULTS.map(t => Object.assign({}, t));
  const list = JSON.parse(snap.get("json") || "[]");   // 壊れていたらエラーにする（空とみなして上書きしないため）
  if (!Array.isArray(list)) throw new Error("定型文のデータを読めませんでした");
  return list;
}

function ptClean(x) {
  const name = String((x && x.name) || "").trim();
  const text = String((x && x.text) || "").trim();
  if (!name || !text) throw new Error("名前と内容を入力してください");
  if (name.length > 60) throw new Error("名前は60文字までにしてください");
  if (text.length > 4000) throw new Error("内容は4,000文字までにしてください");
  return {
    id: String((x && x.id) || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40),
    cat: String((x && x.cat) || "").trim().slice(0, 20), name, text
  };
}

const ptNewId = () => "pt_" + crypto.randomUUID().slice(0, 13);

async function ptUpdate(change) {
  return db.runTransaction(async tx => {
    const list = ptItems(await tx.get(PT_REF()));
    const extra = change(list) || {};
    if (list.length > PT_MAX_ITEMS) throw new Error("定型文は" + PT_MAX_ITEMS + "件までです。使わないものを削除してください");
    const json = JSON.stringify(list);
    if (Buffer.byteLength(json, "utf8") > PT_MAX_BYTES) throw new Error("定型文の合計が大きすぎます。使わないものを削除してください");
    tx.set(PT_REF(), { json, updatedAt: nowSec() }, { merge: true });   // starterV を消さないように追記
    return Object.assign({ items: list }, extra);
  });
}

// おすすめ定型文（prompt-templates-starter.json）を共有に入れる。1回だけ（消した・直した定型文を戻さないため）
//   同じ名前の定型文があれば、そちらを残す
const PT_STARTER_VER = 1;
async function seedStarterTemplates(starter) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(PT_REF());
    if (snap.exists && Number(snap.get("starterV") || 0) >= PT_STARTER_VER) return 0;
    const list = ptItems(snap);
    const key = s => String(s).normalize("NFKC").toLowerCase().trim();
    const names = new Set(list.map(t => key(t.name)));
    const add = starter.map(ptClean).filter(t => !names.has(key(t.name))).slice(0, Math.max(0, PT_MAX_ITEMS - list.length));
    add.forEach(t => { t.id = ptNewId(); list.push(t); });
    tx.set(PT_REF(), { json: JSON.stringify(list), updatedAt: nowSec(), starterV: PT_STARTER_VER }, { merge: true });
    return add.length;
  });
}

// 仕分けのAIに渡す定型文の一覧（番号・名前・内容の頭だけ）。「書き方」の定型文は、用件が決まらないので入れない
const PT_AI_MAX = 120;
const PT_AI_CHARS = 160;
function ptForAi(items) {
  // 上限を超えた時は、新しく追加したものを優先して残す
  return items.filter(t => t.cat !== "書き方").slice(-PT_AI_MAX).map(t => ({ id: t.id, name: t.name, text: t.text.replace(/\s+/g, " ").slice(0, PT_AI_CHARS) }));
}
// AIが選んだ番号を、定型文の { id, name } に直す（ない番号・重複は捨てる。最大3つ）
function ptPick(nums, tpls) {
  const out = [];
  (Array.isArray(nums) ? nums : []).forEach(n => {
    const t = tpls[Number(n) - 1];
    if (t && out.length < 3 && !out.some(x => x.id === t.id)) out.push({ id: t.id, name: t.name });
  });
  return out;
}

async function getPromptTemplates() {
  return ptItems(await PT_REF().get());
}

async function savePromptTemplate(item) {
  const x = ptClean(item);
  if (!x.id) x.id = ptNewId();
  return ptUpdate(list => {
    const i = list.findIndex(t => t.id === x.id);
    if (i === -1) list.push(x); else list[i] = x;
    return { id: x.id };
  });
}

async function deletePromptTemplate(id) {
  return ptUpdate(list => {
    const i = list.findIndex(t => t.id === String(id || ""));
    if (i !== -1) list.splice(i, 1);
  });
}

// 以前の「端末ごとの保存」からの取り込み。名前と内容が同じものは入れない
async function importPromptTemplates(items) {
  const add = [];
  (Array.isArray(items) ? items : []).slice(0, 200).forEach(x => { try { add.push(ptClean(x)); } catch (e) {} });
  return ptUpdate(list => {
    let added = 0;
    add.forEach(x => {
      if (list.some(t => t.name === x.name && t.text === x.text)) return;
      x.id = ptNewId();
      list.push(x);
      added++;
    });
    return { added };
  });
}

// ==============================
// ルームごとの「状況の整理」メモ（cw_room_notes/{ルームID}）
// ==============================
const ROOM_NOTE_MAX = 3000;
const roomNoteRef = rid => db.collection("cw_room_notes").doc(safeRid(rid));

async function getRoomNote(roomId) {
  const rid = String(roomId || "").replace(/[^0-9]/g, "");
  if (!rid) return { summary: "", updatedAt: 0, updatedBy: "" };
  const key = "room_note_" + rid;
  const hit = cacheGet(key);
  if (hit) return hit;
  let out = { summary: "", updatedAt: 0, updatedBy: "" };
  try {
    const snap = await roomNoteRef(rid).get();
    if (snap.exists) {
      const d = snap.data();
      out = { summary: String(d.summary || ""), updatedAt: d.updatedAt || 0, updatedBy: d.updatedBy || "" };
    }
  } catch (e) {
    console.error("状況メモの読み込みに失敗: " + e.message);
  }
  cachePut(key, out, 60);
  return out;
}

async function saveRoomNote(p) {
  const rid = safeRid(p.room_id);
  const summary = String(p.summary || "").trim();
  if (summary.length > ROOM_NOTE_MAX) throw new Error("状況メモが長すぎます（" + ROOM_NOTE_MAX + "文字まで）");
  const data = {
    summary, roomName: String(p.room_name || "").slice(0, 100),
    updatedBy: String(p.by || "").slice(0, 40), updatedAt: nowSec()
  };
  await roomNoteRef(rid).set(data);
  cacheRemove("room_note_" + rid);
  return { summary: data.summary, updatedAt: data.updatedAt, updatedBy: data.updatedBy };
}

// ルームの最近のやり取り（最大40件）と、いまのメモから「状況の整理」をAIで作る（保存はしない）
async function summarizeRoom(token, p, given) {
  const rid = safeRid(p.room_id);
  const msgs = given ? given.msgs : await cw(token, "get", "/rooms/" + rid + "/messages?force=1");
  const list = (Array.isArray(msgs) ? msgs : []).slice(-40);
  if (!list.length) throw new Error("このルームにはメッセージがありません");
  const myIds = given ? given.myIds : (await getMyIds()).map(String);
  const fmt = t => new Date((t || 0) * 1000).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const lines = list.map(m => {
    const id = String(m.account && m.account.account_id);
    const who = ((m.account && m.account.name) || "") + (myIds.indexOf(id) !== -1 ? "【自社】" : "");
    return "[" + fmt(m.send_time) + "] " + who + "：" + stripTags(m.body).slice(0, 800);
  }).join("\n");
  const current = (await getRoomNote(rid)).summary;

  const prompt = "以下は、物流倉庫（自社）と相手との" + (given ? "LINEのトーク" : "Chatworkルーム") + "「" + String(p.room_name || "ルーム") + "」のやり取りです。\n"
    + "次にこのルームで返信する担当者が、すぐ状況をつかめるように整理してください。\n\n"
    + "【整理の決まり】\n"
    + "・次の見出しで、それぞれ「・」で始まる短い箇条書きにする（該当がなければ「・特になし」）\n"
    + "　【相手について】【進行中の件】【約束・期限】【こちらの対応待ち】【注意点】\n"
    + "・やり取りに書かれている事実だけを書き、推測はしない。日付は分かる範囲で入れる\n"
    + "・終わった件は書かない。いまのメモにあって、やり取りで終わったと分かる件は消す\n"
    + "・いまのメモにあって、やり取りから確認できない件はそのまま残す\n"
    + "・全体で" + 600 + "文字くらいまでにまとめる。記号（*や#）は使わない\n\n"
    + "【いまのメモ】\n" + (current || "なし") + "\n\n"
    + "【やり取り（古い順）】\n" + lines
    + "\n\n整理した内容だけを出力してください。";
  const summary = await callAI(prompt);
  return { summary: summary.slice(0, ROOM_NOTE_MAX) };
}

// ==============================
// Chatworkで直接送った返信を、AI添削ログ（ai_brushup_feedback）に入れる
// ==============================

// 文章の目印（タグ・空白を除いた本文のハッシュ）
function textMark(body) {
  const s = stripTags(body).replace(/\s+/g, "");
  return s ? crypto.createHash("sha1").update(s, "utf8").digest("hex").slice(0, 16) : "";
}

// コックピットから送った文の目印を残す（ルームごとに最新30件）
async function markSentFromCockpit(roomId, body) {
  const rid = String(roomId || "").replace(/[^0-9]/g, "");
  const mark = textMark(body);
  if (!rid || !mark) return;
  const ref = db.collection("cw_sent_marks").doc(rid);
  try {
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const marks = (snap.exists && Array.isArray(snap.get("marks"))) ? snap.get("marks") : [];
      marks.push(mark);
      tx.set(ref, { marks: marks.slice(-30), updatedAt: nowSec() });
    });
  } catch (e) {
    console.error("送信の目印を残せませんでした: " + e.message);
  }
}

// メッセージ一覧から「お客様のメッセージ → 自社の返信」の組を作る
//   since より後に送られた返信だけを対象にする（同じ返信を何度も保存しないため）
function pickReplyPairs(msgs, learnIds, myIds, since) {
  const isLearn = m => learnIds.indexOf(String(m.account && m.account.account_id)) !== -1;
  const isMine = m => isLearn(m) || myIds.indexOf(String(m.account && m.account.account_id)) !== -1;
  const pairs = [];
  msgs.forEach((m, idx) => {
    if ((m.send_time || 0) <= since || !isLearn(m)) return;
    const replyText = stripTags(m.body);
    if (replyText.length < 6) return;
    // 直前に続いているお客様のメッセージ（最大3件）をまとめて「問い合わせ」にする
    const qs = [];
    for (let j = idx - 1; j >= 0 && qs.length < 3; j--) {
      if (isMine(msgs[j])) break;
      qs.unshift(msgs[j]);
    }
    if (!qs.length) return;
    const question = qs.map(q => stripTags(q.body)).filter(s => s).join("\n").slice(0, 1500);
    if (!question) return;
    pairs.push({
      id: String(m.message_id),
      data: {
        question,
        questionSender: (qs[qs.length - 1].account && qs[qs.length - 1].account.name) || "",
        questionTime: qs[qs.length - 1].send_time || 0,
        replyText: replyText.slice(0, 3000),
        replierId: String(m.account && m.account.account_id),
        replierName: (m.account && m.account.name) || "",
        replyTime: m.send_time || 0
      }
    });
  });
  return pairs;
}

// AI添削ログ用のデータに変換
function toFeedbackLog(acc, rid, roomName, pr) {
  const d = pr.data;
  return {
    source: "chatwork_direct", messageId: pr.id,
    account: d.replierName || acc, cockpitAccount: acc, replierId: d.replierId,
    mode: "reply", tab: "Chatwork直接",
    roomId: rid, roomName: roomName || "",
    userEditedText: d.replyText, finalText: d.replyText,
    usedAi: false, draftId: null, aiGeneratedText: null, customPrompt: null, generateCount: 0,
    reusedLastSent: false,
    context: (d.questionSender ? d.questionSender + "：" : "") + d.question,
    finalLength: d.replyText.length,
    updatedAt: admin.firestore.Timestamp.fromMillis((d.replyTime || nowSec()) * 1000)
  };
}

// チャット添削ログ・渡辺さんQ&Aから、マニュアルに未記載／更新が必要なQ&A候補だけを抽出する
async function extractQaCandidates(p) {
  const rawSamples = Array.isArray(p.samples) ? p.samples : [];
  // 実際に送信された修正例を優先し、最大50件に制限
  const samples = rawSamples
    .filter(s => s && typeof s.ai === "string" && s.ai.trim())
    .slice(0, 50);

  if (samples.length < 1) {
    throw new Error("対象となる添削ログがありません");
  }

  const manualContent = String(p.manualContent || "").slice(0, 30000);
  const watanabeQaList = Array.isArray(p.watanabeQaList) ? p.watanabeQaList.slice(0, 30) : [];

  const cut = (s, n) => {
    s = String(s || "");
    return s.length > n ? s.slice(0, n) + "…" : s;
  };

  const lines = samples.map((s, i) => {
    const modeLabel = s.mode === "compose" ? "新規発信" : "返信";
    const scopeLabel = s.internal ? "社内" : "社外";
    const statusLabel = s.sent
      ? (s.sent.trim() === s.ai.trim() ? "（AI案のまま送信）" : "（修正して送信）")
      : "（未送信）";

    return [
      `■例${i + 1}（${modeLabel}・${scopeLabel}${s.level ? "・" + s.level : ""}）${statusLabel}`,
      `AIへの指示：${cut(s.prompt, 250)}`,
      `AI案：\n${cut(s.ai, 500)}`,
      s.sent ? `実際に送った文：\n${cut(s.sent, 500)}` : ""
    ].filter(Boolean).join("\n");
  }).join("\n\n");

  const qaText = watanabeQaList.length
    ? watanabeQaList.map((q, i) => [
        `■Q&A${i + 1}${q.roomName ? "（ルーム：" + q.roomName + "）" : ""}`,
        `質問：${cut(q.question || q.q || "", 200)}`,
        `回答：${cut(q.answer || q.a || "", 400)}`
      ].join("\n")).join("\n\n")
    : "（なし）";

  const prompt = [
    "あなたは、物流倉庫のカスタマーサポート運用マニュアルを整備する担当です。",
    "返信文の書き方・トーン・改行などの文章ルールは別途ドキュメントで管理しているため、文体や表現の直しは対象外です。",
    "【マニュアル本文】【渡辺さんへの回答済みQ&A】【添削ログ】を照合し、業務ルール・手順・仕様・請求や契約条件など、",
    "マニュアルに未記載または更新が必要なQ&A候補だけを抽出してください。",
    "",
    "【抽出の決まり】",
    "・すでにマニュアルに十分記載されている内容は除外する",
    "・単なる言い回し変更、敬語調整、改行・空行・宛名の修正、単発の固有名詞（追跡番号・金額・特定案件の個別事情など）は除外する",
    "・他の問い合わせ対応や今後の案内にも再利用できる汎用的な業務知識・例外ルールを優先する",
    "・reason には「新規追加／既存記載の補足・修正」の別と、なぜ必要かの根拠を簡潔に書く",
    "",
    "【出力】次のJSONだけを返してください（コードブロックや前置き・後書きは不要）",
    '{"qaCandidates":[{"category":"カテゴリ","question":"質問","answer":"回答","reason":"抽出理由"}]}',
    "",
    "【マニュアル本文】\n" + (manualContent || "（未選択または本文なし）"),
    "【渡辺さんへの回答済みQ&A（最新知見）】\n" + qaText,
    "【添削ログ】\n" + lines
  ].join("\n");

  const text = await callAI(prompt, { json: true });

  let data;
  try {
    const cleaned = String(text)
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    data = JSON.parse(jsonMatch ? jsonMatch[0] : cleaned);
  } catch (e) {
    throw new Error("Q&A候補の抽出結果を読み取れませんでした。もう一度お試しください");
  }

  return {
    qaCandidates: Array.isArray(data.qaCandidates)
      ? data.qaCandidates
          .filter(x => x && typeof x.question === "string" && typeof x.answer === "string" && x.question.trim() && x.answer.trim())
          .map(x => ({
            category: String(x.category || "その他").trim(),
            question: String(x.question || "").trim(),
            answer: String(x.answer || "").trim(),
            reason: String(x.reason || "").trim()
          }))
          .slice(0, 30)
      : []
  };
}

// ==============================
// セラー情報検索（ルーム名に含まれる管理番号で検索）
//   ※ 各スプレッドシートを、Cloud Functions のサービスアカウントに「閲覧者」で共有しておくこと
// ==============================
/**
 * ▼ 追加で表示したい列はシートごとに「extraFields」に書きます
 *   label  … 画面に出す項目名
 *   col    … 列のアルファベット（例: "K"）
 *   header … 列の見出し名（含まれていればOK。列がずれても追従します）
 *   yesno  … ◯×で表示したい時に指定（任意） { yes: "◯にする文字", no: "×にする文字" } ※空欄は×
 *   fixed  … 列を見ずに常に同じ値を表示（例: fixed: "◯"）
 *
 * ▼ 管理番号の列
 *   kanriHeader … 見出し名（先頭が一致する列を使う。列が増えてもずれない）。見つからない時は kanriCol
 *   kanriCol    … 列番号（A列=0）
 */
const SELLER_SHEETS = [
  {
    sheetLabel: "シート1",
    spreadsheetId: "1oOqn_2OSkubEV5xUky0jl7QvSkoeSawLGvn5l2Xgx10", sheetName: "フォームの回答 1", kanriCol: 0,
    extraFields: [
      { label: "動画撮影オプション", header: "動画撮影オプション", yesno: { yes: "利用する", no: "利用しない" } }
    ]
  },
  {
    sheetLabel: "シート2",
    spreadsheetId: "1hsEfgrnPw7nBw9Er6tfO1_jZgbL7_PuIVmw34n8Dy0w", sheetName: "フォームの回答 1", kanriCol: 22, kanriHeader: "アカウント名",
    extraFields: [
      { label: "動画撮影オプション", header: "動画オプション", yesno: { yes: "はい", no: "いいえ" } }
    ]
  },
  {
    sheetLabel: "シート3",
    spreadsheetId: "1n_1x-OIfeqWdv9J0eOYVMcAjKEtOb9KHkiFO4zoXV2k", sheetName: "フォームの回答 1", kanriCol: 23, kanriHeader: "アカウント名",
    extraFields: [
      { label: "動画撮影オプション", header: "動画撮影オプション", yesno: { yes: "利用する", no: "利用しない" } }
    ]
  },
  {
    sheetLabel: "シート4",
    spreadsheetId: "1QFgSUeyvPFFtrTmla4lC3qEstpujfsjLdGw01yNoQtQ", sheetName: "フォームの回答 1", kanriCol: 18, kanriHeader: "アカウント名",
    extraFields: [
      { label: "動画撮影オプション", header: "動画撮影オプション", yesno: { yes: "利用する", no: "利用しない" } }
    ]
  },
  {
    sheetLabel: "シート5",
    spreadsheetId: "1Kgg23A-U5beQVuARzOQw70YZ1psUoQkQnUSQ0IljxFI", sheetName: "フォームの回答 1", kanriCol: 9,
    extraFields: [
      { label: "動画撮影オプション", fixed: "◯" }
    ]
  }
];

const sheetsAuth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });

async function readSheetValues(spreadsheetId, sheetName) {
  const client = await sheetsAuth.getClient();
  const url = "https://sheets.googleapis.com/v4/spreadsheets/" + spreadsheetId + "/values/"
    + encodeURIComponent("'" + sheetName.replace(/'/g, "''") + "'") + "?valueRenderOption=FORMATTED_VALUE";
  const res = await client.request({ url, timeout: 20000 });   // 20秒で打ち切る（固まって「読み込み中」のままにならないように）
  return (res.data && res.data.values) || [];
}

function colLetterToIndex(letter) {
  const s = String(letter).trim().toUpperCase();
  let n = 0;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n - 1;
}

function resolveExtraCols(fields, headers) {
  return (fields || []).map(f => {
    if (f.fixed !== undefined) return { label: f.label, idx: -1, fixed: String(f.fixed) };
    let idx = -1;
    if (f.col) idx = colLetterToIndex(f.col);
    else if (f.header) idx = headers.findIndex(h => String(h).indexOf(f.header) !== -1);
    return { label: f.label || f.header || f.col, idx, yesno: f.yesno || null };
  });
}

// ◯×表示に変換（「利用しない」を先に判定して誤判定を防ぐ）
function toMaruBatsu(value, yesno) {
  const v = String(value || "").trim();
  if (!v) return "×";
  if (yesno.no && v.indexOf(yesno.no) !== -1) return "×";
  if (yesno.yes && v.indexOf(yesno.yes) !== -1) return "◯";
  return v;
}

const cell = v => (v === undefined || v === null) ? "" : String(v);

// 全角英数字を半角にして小文字化
function normalize(s) {
  return String(s)
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .trim()
    .toLowerCase();
}

// 管理番号が「単独の番号として」ルーム名に含まれているか
function containsKanri(text, kanri) {
  let from = 0;
  while (true) {
    const idx = text.indexOf(kanri, from);
    if (idx === -1) return false;
    const before = idx > 0 ? text.charAt(idx - 1) : "";
    const after = text.charAt(idx + kanri.length);
    if (!/[0-9a-z]/.test(before) && !/[0-9a-z]/.test(after)) return true;
    from = idx + 1;
  }
}

const SELLER_CACHE_SEC = 600; // 10分

async function loadSellerRows(t, useCache) {
  const key = "seller_rows_" + t;
  if (useCache) {
    const hit = cacheGet(key);
    if (hit) return hit;
  }
  const conf = SELLER_SHEETS[t];
  const rows = [];
  const data = await readSheetValues(conf.spreadsheetId, conf.sheetName);
  if (data.length >= 2) {
    const headers = data[0].map(cell);
    let colName = -1, colShop = -1, colId = -1, colPass = -1;
    headers.forEach((h0, c) => {
      const h = h0.trim();
      if (h.indexOf("お名前") !== -1) colName = c;
      if (h.indexOf("ショップ名") !== -1) colShop = c;
      if (h === "ID" || h.indexOf("ログインID") !== -1) colId = c;
      if (h === "PW" || h.indexOf("パスワード") !== -1 || h.indexOf("rakko.tools") !== -1) colPass = c;
    });
    const extraCols = resolveExtraCols(conf.extraFields, headers);
    let kanriCol = conf.kanriCol;
    if (conf.kanriHeader) {
      const hit = headers.findIndex(h => String(h).trim().indexOf(conf.kanriHeader) === 0);
      if (hit !== -1) kanriCol = hit;
    }
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      const raw = row[kanriCol];
      if (raw === undefined || raw === null || raw === "") continue;
      const k = normalize(raw);
      if (k.length < 2) continue;
      rows.push({
        k,
        kanriNo: cell(raw),
        name: colName !== -1 && row[colName] ? cell(row[colName]) : "不明",
        shopName: colShop !== -1 && row[colShop] ? cell(row[colShop]) : "不明",
        id: colId !== -1 && row[colId] ? cell(row[colId]) : "未登録",
        pass: colPass !== -1 && row[colPass] ? cell(row[colPass]) : "未登録",
        sheetLabel: conf.sheetLabel || "",
        extras: extraCols.map(ec => {
          if (ec.fixed !== undefined) return { label: ec.label, value: ec.fixed };
          if (ec.idx < 0) return { label: ec.label, value: "（列が見つかりません）" };
          if (ec.yesno) return { label: ec.label, value: toMaruBatsu(row[ec.idx], ec.yesno) };
          return { label: ec.label, value: cell(row[ec.idx]) || "未登録" };
        })
      });
    }
  }
  cachePut(key, rows, SELLER_CACHE_SEC);
  return rows;
}

async function findSeller(searchKey, useCache) {
  let best = null, bestLen = 0;
  const all = await Promise.all(SELLER_SHEETS.map((_, t) =>
    loadSellerRows(t, useCache).catch(e => { console.error("シート" + (t + 1) + "を開けません: " + e.message); return []; })
  ));
  all.forEach(rows => rows.forEach(r => {
    if (r.k.length > bestLen && containsKanri(searchKey, r.k)) { best = r; bestLen = r.k.length; }
  }));
  return best;
}

async function getSellerInfoByChatworkId(keyword) {
  if (!keyword) return { seller: { error: "検索キーワードが空です" } };
  const searchKey = normalize(keyword);
  if (searchKey.length < 2) return { seller: { error: "検索キーワードが短すぎます" } };

  // まずキャッシュで検索 → 見つからなければシートを読み直して再検索（新規セラー対策）
  const best = (await findSeller(searchKey, true)) || (await findSeller(searchKey, false));
  if (!best) return { seller: { error: "見つかりません" } };

  const ovAll = await getOptionOverrides();
  const extras = (best.extras || []).map(e => {
    const o = (ovAll[e.label] || {})[best.k];
    return o ? { label: e.label, value: o.v, manual: true, note: o.note || "" } : e;
  });
  return {
    seller: {
      kanriNo: best.kanriNo, name: best.name, shopName: best.shopName,
      id: best.id, pass: best.pass, sheetLabel: best.sheetLabel, extras
    }
  };
}

// Chatworkのタグを外して読みやすくする
function stripTags(s) {
  return String(s || "")
    .replace(/\[download:\d+\]([\s\S]*?)\[\/download\]/g, "📎$1")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

// ==============================
// オプション加入セラーの一覧（連絡用）
// ==============================
async function getOptionSellers(token, label) {
  label = String(label || "動画撮影オプション");
  const rooms = slimRooms(await cw(token, "get", "/rooms")).map(r => ({ r, n: normalize(r.name) }));
  const ov = (await getOptionOverrides())[label] || {};
  const seen = {};
  const sellers = [];

  const findRoom = k => {
    let match = null;
    rooms.forEach(x => {
      if (containsKanri(x.n, k) && (!match || (x.r.last_update_time || 0) > (match.last_update_time || 0))) match = x.r;
    });
    return match;
  };
  const pushSeller = (base, k, o) => {
    const match = findRoom(k);
    sellers.push({
      kanriNo: base.kanriNo, name: base.name, shopName: base.shopName, sheetLabel: base.sheetLabel,
      manual: !!o, note: o ? (o.note || "") : "", by: o ? (o.by || "") : "",
      room_id: match ? match.room_id : null,
      room_name: match ? match.name : "",
      unread_num: match ? Number(match.unread_num || 0) : 0,
      last_update_time: match ? (match.last_update_time || 0) : 0
    });
  };

  for (let t = 0; t < SELLER_SHEETS.length; t++) {
    let rows = [];
    try { rows = await loadSellerRows(t, true); } catch (e) {}
    rows.forEach(row => {
      if (seen[row.k]) return;
      const o = ov[row.k];
      const ex = (row.extras || []).filter(e => e.label === label)[0];
      const value = o ? o.v : (ex ? ex.value : "");
      if (value !== "◯") return;
      seen[row.k] = true;
      pushSeller(row, row.k, o);
    });
  }

  // シートに見当たらないが、手動で「加入」にしたセラー
  Object.keys(ov).forEach(k => {
    const o = ov[k];
    if (o.v !== "◯" || seen[k]) return;
    seen[k] = true;
    pushSeller({ kanriNo: o.kanriNo || k, name: "不明", shopName: "（シートに見当たりません）", sheetLabel: "手動" }, k, o);
  });

  // 手動で「未加入」にしたセラー
  const removed = Object.keys(ov).filter(k => ov[k].v === "×").map(k => ({
    kanriNo: ov[k].kanriNo || k, note: ov[k].note || "", by: ov[k].by || "", at: ov[k].at || 0
  }));

  sellers.sort((a, b) =>
    ((b.unread_num > 0) - (a.unread_num > 0)) || ((!!b.room_id) - (!!a.room_id)) || (b.last_update_time - a.last_update_time));
  return { label, sellers, removed };
}

// ==============================
// 撮影オプション一覧アプリ用（Chatworkは使わない、表示専用）
//   スプレッドシートの回答に、コックピットで手動修正した内容（Firestore の option_overrides）を反映して返す
// ==============================
async function getOptionList(label, fresh) {
  label = String(label || "動画撮影オプション");
  const cacheKey = "option_list_" + label;
  const hit = fresh ? null : cacheGet(cacheKey);   // 🔄のときはキャッシュを使わない
  if (hit) return hit;

  // 手動修正（コックピットの「🎥 撮影オプション」で変更した内容）
  //   保存先はコックピットと同じ cw_server/option_overrides（JSON）
  const ov = {};
  try {
    const all = await getOptionOverrides();
    const byLabel = all[label] || {};
    Object.keys(byLabel).forEach(k => { if (k.length >= 2) ov[k] = byLabel[k]; });
  } catch (e) {
    console.error("手動修正の読み込みに失敗: " + e.message);
  }

  const seen = {};
  const sellers = [];
  for (let t = 0; t < SELLER_SHEETS.length; t++) {
    let rows = [];
    try { rows = await loadSellerRows(t, true); } catch (e) { console.error("シート" + (t + 1) + "を開けません: " + e.message); }
    rows.forEach(row => {
      if (seen[row.k]) return;
      const o = ov[row.k];
      const ex = (row.extras || []).filter(e => e.label === label)[0];
      const value = o ? o.v : (ex ? ex.value : "");
      if (value !== "◯") return;
      seen[row.k] = true;
      sellers.push({ kanriNo: row.kanriNo, shopName: row.shopName, name: row.name, sheetLabel: row.sheetLabel, manual: !!o, note: o ? (o.note || "") : "" });
    });
  }
  // シートにないが、手動で「加入」にしたセラー
  Object.keys(ov).forEach(k => {
    const o = ov[k];
    if (o.v !== "◯" || seen[k]) return;
    seen[k] = true;
    sellers.push({ kanriNo: o.kanriNo || k, shopName: o.shopName || "（シートに見当たりません）", name: "", sheetLabel: "手動", manual: true, note: o.note || "" });
  });

  sellers.sort((a, b) => String(a.kanriNo).localeCompare(String(b.kanriNo), "ja", { numeric: true }));
  const result = { label, sellers, updatedAt: nowSec() };
  cachePut(cacheKey, result, 120);   // 2分キャッシュ
  return result;
}

// オプション加入状況の手動修正（シートより優先）
async function getOptionOverrides() {
  const obj = await loadJsonDoc("option_overrides", {});
  return (obj && typeof obj === "object") ? obj : {};
}

async function setOptionOverride(p) {
  const label = String(p.label || "動画撮影オプション");
  const kanriRaw = String(p.kanri || "").trim();
  const k = normalize(kanriRaw);
  if (k.length < 2) throw new Error("管理番号を正しく入力してください");
  const value = String(p.value || "");
  if (value !== "◯" && value !== "×" && value !== "") throw new Error("指定が正しくありません");

  const ref = db.collection("cw_server").doc("option_overrides");
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    let all = {};
    try { all = JSON.parse((snap.exists && snap.get("json")) || "{}") || {}; } catch (e) {}
    if (!all[label]) all[label] = {};
    if (value === "") {
      delete all[label][k];
    } else {
      all[label][k] = {
        v: value, kanriNo: kanriRaw,
        note: String(p.note || "").slice(0, 200),
        by: String(p.by || "").slice(0, 40),
        at: nowSec()
      };
    }
    tx.set(ref, { json: JSON.stringify(all), updatedAt: nowSec() });
  });
  return { ok: true };
}

// ==============================
// 要対応タブ用
// ==============================
const TODO_MAX_FETCH = 100;

async function getTodoBundle(token, p) {
  const handled = p.handled || {};
  const baseline = Number(p.baseline) || 0;
  const rooms = slimRooms(await cw(token, "get", "/rooms"));

  let cands = rooms.filter(r => {
    const rid = String(r.room_id);
    const eff = Object.prototype.hasOwnProperty.call(handled, rid)
      ? Number(handled[rid]) || 0
      : (Number(r.unread_num || 0) > 0 ? 0 : baseline);
    return (r.last_update_time || 0) > eff;
  }).sort((a, b) => (b.last_update_time || 0) - (a.last_update_time || 0));

  const truncated = cands.length > TODO_MAX_FETCH;
  cands = cands.slice(0, TODO_MAX_FETCH);

  const [latest, myIds, later] = await Promise.all([
    fetchLatest(token, cands.map(r => String(r.room_id))), getMyIds(), getLater(p.account)
  ]);
  return { rooms, latest, my_ids: myIds, later, truncated };
}

// ==============================
// Chatwork → Firestore 同期（1分ごと）
// ==============================
const SYNC_FETCH_BUDGET = 25;
const SYNC_RECENT_DAYS = 14;
const SYNC_MSG_KEEP = 20;

// メッセージ本文を置くコレクション名（合言葉から作る推測できない名前。画面側と同じ計算）
function msgCollection() {
  const hex = crypto.createHash("sha256").update((APP_SECRET.value() || "") + ":cwm", "utf8").digest("hex");
  return "cwm_" + hex.slice(0, 32);
}

// Firestoreに置くメッセージ本文（最新20件）
function slimMsgsForDoc(msgs) {
  return msgs.slice(-SYNC_MSG_KEEP).map(m => ({
    message_id: String(m.message_id),
    send_time: m.send_time || 0,
    body: String(m.body || "").slice(0, 5000),
    account: {
      account_id: String((m.account && m.account.account_id) || ""),
      name: (m.account && m.account.name) || "",
      avatar_image_url: (m.account && m.account.avatar_image_url) || ""
    }
  }));
}

// 編集・削除の直後に、そのルームの本文をFirestoreで更新（ほかのスタッフの画面にもすぐ反映）
async function refreshRoomMsgDoc(account, token, roomId) {
  try {
    const rid = safeRid(roomId);
    const got = await fetchMessages(token, rid);
    if (got.msgs === null) return;
    const last = got.msgs[got.msgs.length - 1];
    await db.collection(msgCollection()).doc(account + "_" + rid).set({
      account, roomId: rid, lastMsgId: last ? String(last.message_id) : "", messages: slimMsgsForDoc(got.msgs)
    }, { merge: true });
  } catch (e) {
    console.error("本文の更新に失敗: " + e.message);
  }
}

// 400件ずつまとめて書き込み
async function commitWrites(writes) {
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    writes.slice(i, i + 400).forEach(w => {
      if (w.del) batch.delete(w.ref);
      else if (w.merge) batch.set(w.ref, w.data, { merge: true });
      else batch.set(w.ref, w.data);
    });
    await batch.commit();
  }
}
const wPatch = (col, id, data) => ({ ref: db.collection(col).doc(id), data, merge: true });
const wSet = (col, id, data) => ({ ref: db.collection(col).doc(id), data });
const wDel = (col, id) => ({ ref: db.collection(col).doc(id), del: true });

// 同期の二重実行を防ぐ
//   サーバーは1台だけ（maxInstances: 1）にして、動いている間は次の回を休む。
//   以前は Firestore で鍵をかけていたが、毎分の読み込みが増えるのでやめた
let syncRunning = false;
let starterSeeded = false;   // おすすめ定型文を入れたか（サーバーが起動するたびに1回だけ確認する）

exports.syncChatworkToFirestore = onSchedule(
  { schedule: "every 1 minutes", timeZone: "Asia/Tokyo", region: REGION, secrets: ALL_SECRETS, timeoutSeconds: 240, memory: "512MiB", retryCount: 0, maxInstances: 1, concurrency: 1 },
  async () => {
    if (syncRunning) return;
    syncRunning = true;
    try {
      if (!starterSeeded) {
        try {
          const n = await seedStarterTemplates(require("./prompt-templates-starter.json"));
          starterSeeded = true;
          if (n) console.log("おすすめ定型文を " + n + " 件登録しました");
        } catch (e) { console.error("おすすめ定型文を登録できませんでした: " + e.message); }
      }
      const myIds = await getMyIds();
      const learn = await buildLearn();
      for (const acc of Object.keys(ACCOUNTS)) {
        const token = ACCOUNTS[acc].value();
        if (!token) continue;
        try {
          await syncAccount(acc, token, myIds, learn);
        } catch (e) {
          console.error(acc + ": " + e.message);
          try {
            await db.collection("cw_sync_status").doc(acc).set(
              { account: acc, lastErrorAt: nowSec(), lastError: String(e.message).slice(0, 300) }, { merge: true });
          } catch (e2) {}
        }
      }
      // LINE：届いたメッセージの仕分けと、動作確認用の記録
      try { await syncLine(); } catch (e) { console.error("line: " + e.message); }
    } finally {
      syncRunning = false;
    }
  }
);

// 直接返信をログに入れる対象と、社内ルーム
async function buildLearn() {
  const learn = { ids: await getLearnIds(), internal: [] };
  try {
    const cfg = await getAiConfig(600);   // 同期では10分キャッシュ（読み込み回数を抑える）
    learn.internal = String(cfg.internalRoomIds || "").split(/[,、\s]+/).filter(x => /^\d+$/.test(x));
    learn.questionRoomId = questionRoomOf(cfg);
  } catch (e) {}
  return learn;
}

// 🔄ボタン：今すぐChatworkを確認して Firestore に反映（画面は自動で更新される）
const lastSyncNow = {};
async function syncNow(account, token) {
  if (!ACCOUNTS[account]) throw new Error("アカウントの指定が正しくありません: " + account);
  const now = Date.now();
  if (lastSyncNow[account] && now - lastSyncNow[account] < 10000) return { skipped: true };   // 連打よけ（10秒）
  lastSyncNow[account] = now;
  await syncAccount(account, token, await getMyIds(), await buildLearn(), { freshState: true });
  return { synced: true, later: await getLater(account) };
}

// 同期の進み具合はサーバーのメモリに持ち、Firestoreは「起動直後に1回読む」「変わった時だけ書く」
//   （毎分 Firestore を読み書きしないので、読み込み回数が大きく減る）
const syncStateMem = {};
async function loadSyncState(key, fresh) {
  if (fresh || !syncStateMem[key]) {
    const obj = await loadJsonDoc(key, {});
    syncStateMem[key] = { obj, json: JSON.stringify(obj) };
  }
  return syncStateMem[key].obj;
}
async function saveSyncState(key, obj) {
  const json = JSON.stringify(obj);
  const cur = syncStateMem[key];
  if (cur && cur.json === json) return;   // 変化なし → 書かない
  await saveJsonDoc(key, obj);
  syncStateMem[key] = { obj, json };
}

const syncStatusMem = {};

// 自社かどうかの判定などを変えた時に上げる（上げると、最近のルームを1回だけ取り直す）
const SYNC_VER = 4;   // 3：スタッフだけのルームを自動で社内ルーム扱いにした / 4：スタッフからの依頼を別に記録

const st0 = (state, rid) => state[rid] || {};

async function syncAccount(acc, token, myIds, learn, opt = {}) {
  const ownerIds = await getOwnerIds();   // ラクロジスタッフ・松下のアカウント
  let meId = "";
  try { meId = await getMeId(acc, token); } catch (e) {}
  const msgCol = msgCollection();
  const stateKey = "sync_" + acc;
  const state = await loadSyncState(stateKey, opt.freshState);   // 🔄からの時は、定期同期と食い違わないよう Firestore から読む
  const rooms = slimRooms(await cw(token, "get", "/rooms"));
  const now = nowSec();
  const recent = now - SYNC_RECENT_DAYS * 86400;
  const writes = [];
  const need = [];
  const newState = {};
  const triageTargets = [];
  const newStaffRooms = [];   // 新しくスタッフの依頼が届いたルーム（「後で対応」に入っていたら戻す）

  rooms.forEach(r => {
    const rid = String(r.room_id);
    const st = state[rid] || {};
    const lu = r.last_update_time || 0;
    const un = Number(r.unread_num || 0);
    newState[rid] = { u: lu, n: un, m: st.m || 0, v: st.v || 0 };
    if (st.tm) newState[rid].tm = st.tm;
    if (st.sr) newState[rid].sr = st.sr;   // 仕分け済みの、いちばん新しいスタッフの依頼
    // 仕分けを入れる前から同期済みのルームも、1回だけ取り直して仕分ける（tm がまだないルーム）
    // 判定のしかたを変えた時（SYNC_VER を上げた時）も、1回だけ取り直す
    const stale = (lu > (st.m || 0) || !st.tm || st.v !== SYNC_VER) && (lu >= recent || un > 0);
    if (stale) need.push(r);
    if (st.u !== lu || st.n !== un || !state[rid]) {
      writes.push(wPatch("cw_rooms", acc + "_" + rid, { account: acc, roomId: rid, name: r.name || "", unread: un, lastUpdate: lu }));
    }
  });

  // 更新が新しいルームから順に、最新メッセージを確認
  need.sort((a, b) => (b.last_update_time || 0) - (a.last_update_time || 0));
  const batch = need.slice(0, SYNC_FETCH_BUDGET);
  // スタッフだけのルーム（自動で社内ルーム扱い）。メンバーは6時間キャッシュ
  const autoList = (await getAutoInternal(acc)).slice();
  const liveIds = new Set(rooms.map(r => String(r.room_id)));
  let autoSet = new Set(autoList.filter(id => liveIds.has(id)));   // 退出したルームは外す
  await inChunks(batch, 10, async r => {
    const rid = String(r.room_id);
    if (learn && learn.internal.indexOf(rid) !== -1) return;
    const staffOnly = await isStaffOnlyRoom(token, rid, myIds);
    if (staffOnly === true) autoSet.add(rid);
    else if (staffOnly === false) autoSet.delete(rid);
  });
  const isInternal = rid => !!(learn && learn.internal.indexOf(rid) !== -1) || autoSet.has(rid);
  await inChunks(batch, 25, async r => {
    const rid = String(r.room_id);
    const got = await fetchMessages(token, rid);
    if (got.msgs === null) return; // 取得失敗は次回に持ち越し
    const msgs = got.msgs;

    // 渡辺さんへの質問ルームなら、届いた回答を質問リストに反映
    if (learn && learn.questionRoomId === rid) {
      try { await detectAnswers(rid, msgs); } catch (e) { console.error("回答の読み取りに失敗: " + e.message); }
    }

    // Chatworkで直接送った返信をAI添削ログへ（社内ルームは除く。前回確認した時より後の返信だけ。
    //   コックピットから送った文は、送信時の目印と一致するので除く）
    if (learn && learn.ids.length && !isInternal(rid)) {
      const pairs = pickReplyPairs(msgs, learn.ids, myIds, (state[rid] && state[rid].m) || 0);
      if (pairs.length) {
        let marks = [];
        try {
          const ms = await db.collection("cw_sent_marks").doc(rid).get();
          if (ms.exists && Array.isArray(ms.get("marks"))) marks = ms.get("marks");
        } catch (e) {}
        pairs.forEach(pr => {
          if (marks.indexOf(textMark(pr.data.replyText)) !== -1) return;
          writes.push(wSet("ai_brushup_feedback", "cw_" + pr.id, toFeedbackLog(acc, rid, r.name, pr)));
        });
      }
    }

    const meta = { msgUpdate: r.last_update_time || 0, lastMsgId: "", lastMsgTime: 0, lastMine: false, custTimes: [] };
    // 社内ルーム（渡辺さんとのルームなど）では、渡辺さんなど STAFF_ACCOUNT_IDS の人の発言は「相手からの連絡」として扱う
    //   （自社扱いにすると、渡辺さんからの連絡が要対応に出なくなるため）
    // 社内ルームでは、チャットボットの通知も自社の発言として扱う（要対応に出さない）
    const mineIds = isInternal(rid) ? ownerIds.concat(envIds("BOT_ACCOUNT_IDS")) : myIds;
    // 自社の人の発言でも、このアカウント宛ての依頼（[To:]・返信・タスク）は「相手からの連絡」として扱う
    const isMineMsg = m => mineIds.indexOf(String(m.account && m.account.account_id)) !== -1 && !isRequestToMe(m, meId);
    if (msgs.length) {
      const last = msgs[msgs.length - 1];
      let lastMineIdx = -1;
      msgs.forEach((m, idx) => { if (isMineMsg(m)) lastMineIdx = idx; });
      meta.lastMsgId = String(last.message_id);
      meta.lastMsgTime = last.send_time || 0;
      meta.lastMine = lastMineIdx === msgs.length - 1;
      meta.custTimes = msgs.slice(lastMineIdx + 1).map(m => m.send_time || 0).slice(0, 20);
    }
    // 自社スタッフからの未対応の依頼（cw_rooms には時刻だけ、本文は本文用のコレクションへ）
    const staff = findStaffRequests(msgs, { meId, myIds, ownerIds, botIds: envIds("BOT_ACCOUNT_IDS"), internal: isInternal(rid) });
    const lastReq = staff.reqs[staff.reqs.length - 1];
    if (meId) meta.staffReqTimes = staff.reqs.map(m => m.send_time || 0).slice(-20);
    const prevSync = Number(st0(state, rid).m) || 0;
    if (prevSync && lastReq && (lastReq.send_time || 0) > prevSync) newStaffRooms.push(rid);
    const msgDoc = {
      account: acc, roomId: rid, lastMsgId: meta.lastMsgId, msgUpdate: meta.msgUpdate,
      messages: slimMsgsForDoc(msgs)
    };
    if (meId) msgDoc.staffReqs = slimMsgsForDoc(staff.reqs.slice(-5));
    // 仕分け：最後がお客様の発言で、まだ判定していないメッセージなら判定する
    const st = state[rid] || {};
    // 最後が自社でも、まだ仕分けていないスタッフの依頼（または依頼した本人の追記）があれば判定する
    const lastBy = msgs.length ? String((msgs[msgs.length - 1].account || {}).account_id) : "";
    const staffNew = !!lastReq && (String(st.sr || "") !== String(lastReq.message_id) || staff.reqs.some(m => String(m.account.account_id) === lastBy));
    if (msgs.length && (!meta.lastMine || staffNew)) {
      if (String(st.tm || "") === meta.lastMsgId) {
        newState[rid].tm = st.tm;   // 判定済み（前回の結果がFirestoreに残っている）
      } else {
        const internal = isInternal(rid);
        triageTargets.push({
          rid, name: r.name || "", msgs, mineIds, meId, meta, msgDoc, prevM: st.m || 0, internal,
          isMineMsg: m => isMineMsg(m) && !staff.tail.has(String(m.message_id)), staffReqs: staff.reqs
        });
      }
    } else {
      // 最後が自社の時は、前回の仕分けを残す（一部だけ返信して要対応に残したカードの分類が消えないように）
      if (!msgs.length) {
        meta.triage = "";
        meta.triageSub = "";
        meta.triageFixed = false;
        meta.triageFor = "";
      }
      newState[rid].tm = meta.lastMsgId || "empty";   // 判定不要（最後が自社・メッセージなし）
    }
    writes.push(wPatch("cw_rooms", acc + "_" + rid, meta));
    writes.push(wPatch(msgCol, acc + "_" + rid, msgDoc));   // 上書きではなく追記（判定済みの用件メモを消さないため）
    newState[rid].m = r.last_update_time || 0;
    if (meId) newState[rid].v = SYNC_VER;   // 自分のIDが取れなかった時は、次の同期で取り直す
  });

  // 仕分け（AI）。失敗したルームは「未取得」に戻して、次の同期でもう一度判定する
  if (triageTargets.length) {
    // 1回の同期で仕分けるのは新しいものから TRIAGE_MAX_PER_SYNC 件まで（残りは次の同期で）。
    //   同期が時間切れで止まると、全体の更新が止まって画面から仕分けが消えるため
    triageTargets.sort((a, b) => (b.meta.lastMsgTime || 0) - (a.meta.lastMsgTime || 0));
    triageTargets.slice(TRIAGE_MAX_PER_SYNC).forEach(t => { newState[t.rid].m = t.prevM; });
    const now_ = triageTargets.slice(0, TRIAGE_MAX_PER_SYNC);
    const results = await triageRooms(now_);
    now_.forEach(t => {
      const res = results[t.rid];
      if (res) {
        t.meta.triage = res.cat;
        t.meta.triageSub = res.sub;
        t.meta.triageConf = res.conf;
        t.meta.triageWho = res.who;
        t.meta.triageWhoFixed = false;
        t.meta.triageFixed = false;
        t.meta.triageFor = t.meta.lastMsgId;
        t.msgDoc.triagePoint = res.point;
        t.msgDoc.triageTpl = res.tpl;
        t.msgDoc.triageFor = t.meta.lastMsgId;
        newState[t.rid].tm = t.meta.lastMsgId;
        if (t.staffReqs.length) newState[t.rid].sr = String(t.staffReqs[t.staffReqs.length - 1].message_id);
      } else {
        newState[t.rid].m = t.prevM;
      }
    });
  }

  // 退出・削除されたルームはFirestoreからも消す
  Object.keys(state).forEach(rid => {
    if (!newState[rid]) {
      writes.push(wDel("cw_rooms", acc + "_" + rid));
      writes.push(wDel(msgCol, acc + "_" + rid));
    }
  });

  // 動作確認用の記録は、変化があった時か10分に1回だけ書く（毎分の書き込みを減らす）
  const pending = Math.max(0, need.length - batch.length);
  const statusKey = rooms.length + "_" + pending;
  const lastStatus = syncStatusMem[acc] || {};
  if (writes.length || lastStatus.key !== statusKey || now - (lastStatus.at || 0) >= 600) {
    writes.push(wPatch("cw_sync_status", acc, { account: acc, lastRunAt: now, rooms: rooms.length, pending, lastError: "" }));
    syncStatusMem[acc] = { key: statusKey, at: now };
  }
  // 「後で対応」に入れたルームに、新しいスタッフの依頼が来たら要対応に戻す
  if (newStaffRooms.length) {
    try {
      const later = await getLater(acc);
      const back = newStaffRooms.filter(rid => later.indexOf(rid) !== -1);
      if (back.length) await setLater(acc, back, false);
    } catch (e) { console.error("「後で対応」から戻せませんでした: " + e.message); }
  }
  await commitWrites(writes);
  await saveSyncState(stateKey, newState);
  try { await saveAutoInternal(acc, Array.from(autoSet)); } catch (e) { console.error("スタッフだけのルームを保存できませんでした: " + e.message); }

}

// ==============================
// 返信先のメッセージ（どのメッセージへの返信か）を取ってくる。1回20件まで
// ==============================
async function getReplyRefs(token, refs) {
  const list = (Array.isArray(refs) ? refs : []).slice(0, 20).map(r => ({
    rid: String((r && r.room_id) || "").replace(/[^0-9]/g, ""),
    mid: String((r && r.message_id) || "").replace(/[^0-9]/g, "")
  })).filter(r => r.rid && r.mid);
  const out = {};
  await inChunks(list, 5, async r => {
    const key = r.rid + "-" + r.mid;
    try {
      const m = await cw(token, "get", "/rooms/" + r.rid + "/messages/" + r.mid);
      out[key] = {
        name: (m && m.account && m.account.name) || "",
        body: stripTags(m && m.body).slice(0, 300),
        time: (m && m.send_time) || 0
      };
    } catch (e) {
      out[key] = { error: "返信先のメッセージが見つかりませんでした（削除されたか、別のルームのメッセージです）" };
    }
  });
  return { refs: out };
}

// ==============================
// 送り状の記録（shipments）
//   コックピットの「🚚 送り状」タブに、ヤマトB2・佐川e飛伝の発行済みCSVをドラッグして取り込む
//   shipments/{yamato|sagawa}_{追跡番号}：追跡番号・配送会社・出荷日・お届け先名・注文番号・品名、検索用の keys
//   住所・電話番号は保存しない
// ==============================
const SHIP_CARRIERS = { yamato: "ヤマト運輸", sagawa: "佐川急便" };

// 検索用にそろえる（全角→半角・大文字・空白とハイフンを除く）
function shipNorm(s) {
  return String(s || "")
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[\s\u3000\-‐－−ー―]/g, "")
    .toUpperCase();
}
function shipNormName(s) {
  return String(s || "").replace(/[\s\u3000]/g, "").replace(/(様|殿|御中)$/, "");
}

// 品名の「(No.10266,10267)」からNo.を取り出す（「)」まで読めたものだけ）
function shipNos(texts) {
  const out = [];
  (texts || []).forEach(t => {
    const m = String(t || "").normalize("NFKC").match(/No\.?\s*([\d,，、\s]+)(?=[）)]|$)/iu);
    if (m) m[1].split(/[,，、\s]+/).map(Number).filter(Boolean).forEach(n => { if (out.indexOf(n) === -1) out.push(n); });
  });
  return out.slice(0, 30);
}

function shipKeys(r) {
  const keys = new Set();
  const add = k => { k = String(k || ""); if (k.length >= 4 && k.length <= 60) keys.add(k); };
  add(shipNorm(r.tracking));
  add(shipNorm(r.orderNo));
  add(shipNormName(r.name));
  // 欄まるごとが受注番号のもの（Robot-inの送り状：ヤマトの記事・佐川の品名2「No:受注番号」）を先に入れる（30個までで切れないように）
  (r.texts || []).forEach(t => { const s = String(t || "").trim(); const m = s.match(/^No[:：]\s*(\S.{0,60})$/i); if (m) add(shipNorm(m[1])); else if (/^(No\.?\s*)?[0-9A-Za-z][0-9A-Za-z\-]{5,}$/i.test(s)) add(shipNorm(s.replace(/^No[:：.]?\s*/i, ""))); });
  (r.texts || []).forEach(t => {
    const s = String(t || "");
    // (No.10266,10267) の No.
    const m = s.match(/No\.?\s*([\d,，、\s]+)/i);
    if (m) m[1].split(/[,，、\s]+/).filter(Boolean).forEach(n => add(String(Number(n))));
    // 注文番号らしい英数字（5文字以上）
    (s.match(/[A-Za-z0-9Ａ-Ｚａ-ｚ０-９][A-Za-z0-9Ａ-Ｚａ-ｚ０-９\-‐－_]{4,}/g) || []).forEach(x => add(shipNorm(x)));
  });
  (r.nos || []).forEach(n => add(String(n)));
  return Array.from(keys).slice(0, 30);
}

async function saveShipments(p) {
  const rows = Array.isArray(p.rows) ? p.rows : [];
  if (!rows.length) throw new Error("取り込む行がありません");
  if (rows.length > 500) throw new Error("1回に送れるのは500行までです");
  const writes = [];
  rows.forEach(r => {
    const carrier = SHIP_CARRIERS[r.carrier] ? r.carrier : "";
    const tracking = String(r.tracking || "").replace(/[^0-9]/g, "");
    if (!carrier || tracking.length < 10 || tracking.length > 14) return;
    const texts = (Array.isArray(r.texts) ? r.texts : []).map(t => String(t || "").trim()).filter(Boolean).slice(0, 8);
    const data = {
      carrier, carrierName: SHIP_CARRIERS[carrier], tracking,
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || "")) ? r.date : "",
      name: String(r.name || "").trim().slice(0, 60),
      orderNo: String(r.orderNo || "").trim().slice(0, 60),
      items: texts.join(" / ").slice(0, 300),
      type: String(r.type || "").trim().slice(0, 2),   // ヤマトの送り状種類（0=宅急便、A=ネコポス など）
      nos: shipNos(texts),                             // 品名の「(No.○○,○○)」のNo.
      file: String(r.file || "").slice(0, 100),
      importedAt: nowSec()
    };
    data.keys = shipKeys({ tracking, orderNo: data.orderNo, name: data.name, texts, nos: data.nos });
    writes.push(wPatch("shipments", carrier + "_" + tracking, data));
  });
  // すでに同じ内容で保存されている送り状は書き込まない（書き込み回数を減らす）
  const fresh = [];
  for (let i = 0; i < writes.length; i += 300) {
    const part = writes.slice(i, i + 300);
    const snaps = await db.getAll(...part.map(w => w.ref));
    part.forEach((w, j) => { if (!sameShipment(snaps[j].exists ? snaps[j].data() : null, w.data)) fresh.push(w); });
  }
  await commitWrites(fresh);
  return { saved: fresh.length, same: writes.length - fresh.length, skipped: rows.length - writes.length };
}
function sameShipment(a, b) {
  if (!a) return false;
  return ["carrier", "tracking", "type", "date", "name", "orderNo", "items"].every(k => String(a[k] || "") === String(b[k] || ""))
    && (a.nos || []).join(",") === (b.nos || []).join(",");
}

async function findShipments(q) {
  const raw = String(q || "").trim();
  if (!raw) throw new Error("番号か名前を入力してください");
  const cands = Array.from(new Set([shipNorm(raw), shipNormName(raw)])).filter(k => k.length >= 4);
  // 5〜6桁の No. は先頭の0を外した形でも探す
  if (/^\d{5,6}$/.test(shipNorm(raw))) cands.push(String(Number(shipNorm(raw))));
  if (!cands.length) throw new Error("4文字以上で入力してください");
  const found = {};
  for (const k of Array.from(new Set(cands)).slice(0, 3)) {
    const snap = await db.collection("shipments").where("keys", "array-contains", k).limit(30).get();
    snap.forEach(d => {
      const x = d.data();
      found[d.id] = { carrier: x.carrier, carrierName: x.carrierName, tracking: x.tracking, date: x.date, name: x.name, orderNo: x.orderNo, items: x.items, canceled: !!x.canceled };
    });
  }
  const list = Object.values(found).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 30);
  return { shipments: list };
}

// ==============================
// USアプリ（配送管理アプリ）への出荷依頼
//   チャットのNo.をUSアプリの「コックピットからの依頼」に届ける。USアプリでタップするとそのNo.で検索できる
//   同じルーム・同じNo.の組み合わせで未完了の依頼があれば、新しく作らない
// ==============================
async function createUsRequest(p) {
  const clientId = String(process.env.US_CLIENT_ID || "150").replace(/[^0-9a-zA-Z_-]/g, "") || "150";
  const nos = Array.from(new Set((Array.isArray(p.nos) ? p.nos : String(p.nos || "").split(/[\s,、，]+/))
    .map(x => String(x).replace(/[^0-9]/g, "")).filter(x => x.length >= 1 && x.length <= 7).map(x => String(Number(x)))))
    .filter(x => x !== "0");
  if (!nos.length) throw new Error("No.を入力してください");
  if (nos.length > 100) throw new Error("一度に送れるNo.は100件までです");
  const rid = String(p.room_id || "").replace(/[^0-9]/g, "");
  const sorted = nos.slice().sort((a, b) => Number(a) - Number(b));
  const id = crypto.createHash("sha1").update(rid + ":" + sorted.join(","), "utf8").digest("hex").slice(0, 20);
  const ref = db.collection("deliveryClients").doc(clientId).collection("cockpitRequests").doc(id);
  const snap = await ref.get();
  if (snap.exists && snap.get("status") === "open") return { existed: true, nos: sorted, id };
  await ref.set({
    nos: sorted, status: "open",
    roomId: rid, roomName: String(p.room_name || "").slice(0, 100),
    text: String(p.text || "").slice(0, 1000), memo: String(p.memo || "").slice(0, 500),
    account: String(p.account || ""), by: String(p.by || "").slice(0, 40),
    createdAt: admin.firestore.FieldValue.serverTimestamp(), createdAtSec: nowSec(),
    doneAt: null, doneBy: ""
  });
  return { existed: false, nos: sorted, id };
}

// ==============================
// まとまるくん（出荷処理ツール）への送り状依頼
//   チャットに書かれたお届け先・商品名・数量をAIで読み取り → コックピットで確認 →
//   matomaru_requests/{依頼番号} に保存。まとまるくんの「コックピットからの依頼」で取り込むと、
//   受注CSV＋送り状CSVを読み込んだのと同じ形で一覧に入る（検品シート・送り状CSV・ピック・zaico出庫までそのまま）
// ==============================
async function extractShipments(p) {
  const text = String(p.text || "").slice(0, 6000);
  if (!text.trim()) throw new Error("読み取るメッセージがありません");
  const system = "あなたは物流倉庫の出荷担当です。チャットのメッセージから、送り状を作るための情報を読み取ります。"
    + "書かれていないことは推測せず空欄にしてください。出力はJSONのみ。";
  const prompt = "次のメッセージから、お届け先ごとに情報を読み取ってください。お届け先が複数あれば複数件にします。\n"
    + "商品は、そのお届け先に送る商品名と数量（数量が書かれていなければ1）。商品が書かれていなければ空の配列。\n"
    + "郵便番号は数字7桁（ハイフンなし）。住所は都道府県から番地まで（address）と、建物名・部屋番号（building）に分ける。\n"
    + "電話番号は数字とハイフンのみ。会社名・部署名があれば company に入れる。\n"
    + "配送会社や送り方（ネコポス・コンパクト・宅急便・佐川など）、日付・時間指定、その他の注意があれば memo に短く書く。\n\n"
    + "形式：{\"shipments\": [{\"name\": \"\", \"company\": \"\", \"zip\": \"\", \"address\": \"\", \"building\": \"\", \"tel\": \"\", "
    + "\"items\": [{\"name\": \"\", \"qty\": 1}], \"memo\": \"\"}]}\n\n"
    + "【メッセージ】\n" + text;
  const out = await callAI(prompt, { system, json: true, timeoutMs: 45000 });
  let data;
  try { data = JSON.parse(String(out).replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch (e) { throw new Error("読み取り結果を解析できませんでした"); }
  const str = (v, n) => String(v === undefined || v === null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  const list = (Array.isArray(data.shipments) ? data.shipments : []).slice(0, 30).map(x => ({
    name: str(x.name, 60), company: str(x.company, 60),
    zip: str(x.zip, 10).replace(/[^0-9]/g, "").slice(0, 7),
    address: str(x.address, 120), building: str(x.building, 80),
    tel: str(x.tel, 20).replace(/[^0-9\-]/g, ""),
    items: (Array.isArray(x.items) ? x.items : []).slice(0, 30)
      .map(it => ({ name: str(it && it.name, 80), qty: Math.max(1, parseInt(it && it.qty, 10) || 1) }))
      .filter(it => it.name),
    memo: str(x.memo, 200)
  }));
  return { shipments: list };
}

async function nextMatomaruNo() {
  const ref = db.collection("cw_server").doc("matomaru_seq");
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const n = (snap.exists ? Number(snap.get("n")) || 0 : 0) + 1;
    tx.set(ref, { n, updatedAt: nowSec() });
    return n;
  });
}

async function createMatomaruRequests(p) {
  const list = Array.isArray(p.shipments) ? p.shipments.slice(0, 30) : [];
  if (!list.length) throw new Error("送るお届け先がありません");
  const str = (v, n) => String(v === undefined || v === null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  const carrier = p.carrier === "sagawa" ? "sagawa" : "yamato";
  const payment = p.payment === "chaku" ? "chaku" : "moto";   // moto=元払い（発払い） / chaku=着払い
  let invoiceType = ["0", "8", "A"].indexOf(String(p.invoice_type)) !== -1 ? String(p.invoice_type) : "0";
  if (carrier === "yamato" && payment === "chaku") invoiceType = "5";   // ヤマトB2の着払い
  const d = new Date(Date.now() + 9 * 3600 * 1000);   // 日本時間
  const ymd = String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, "0") + String(d.getUTCDate()).padStart(2, "0");
  const ids = [];
  for (const x of list) {
    const items = (Array.isArray(x.items) ? x.items : []).slice(0, 30)
      .map(it => ({ name: str(it && it.name, 80), qty: Math.max(1, parseInt(it && it.qty, 10) || 1) })).filter(it => it.name);
    const rec = {
      name: str(x.name, 60), company: str(x.company, 60), zip: str(x.zip, 10).replace(/[^0-9]/g, ""),
      address: str(x.address, 120), building: str(x.building, 80), tel: str(x.tel, 20).replace(/[^0-9\-]/g, "")
    };
    if (!rec.name || !rec.zip || !rec.address) throw new Error("お届け先の名前・郵便番号・住所は必須です");
    const no = await nextMatomaruNo();
    const id = "CW" + ymd + "-" + String(no).padStart(4, "0");
    await db.collection("matomaru_requests").doc(id).set({
      id, status: "open", carrier, invoiceType, payment,
      shop: str(p.shop, 60), recipient: rec, items, itemLabel: str(p.item_label, 40) || (items[0] ? items[0].name : ""),
      memo: str(x.memo, 200),
      roomId: String(p.room_id || "").replace(/[^0-9]/g, ""), roomName: str(p.room_name, 100),
      text: String(p.text || "").slice(0, 1500), account: String(p.account || ""), by: str(p.by, 40),
      createdAt: admin.firestore.FieldValue.serverTimestamp(), createdAtSec: nowSec(),
      importedAt: null, importedBy: ""
    });
    ids.push(id);
  }
  return { ids };
}

// ==============================
// 渡辺さんへの質問リスト
//   ① カードの「👤 渡辺さんに聞く」→ 質問ルーム（社内ルーム）に投稿し、同じルームに渡辺さん担当のタスクも作る。
//      cw_questions/Q{番号} に保存（taskId も）。ルームは「後で対応」へ
//   ② 渡辺さんがChatworkで質問メッセージに「返信（↩）」して答える → 同期のときに読み取って「回答済み」に
//      → ルームを「後で対応」から外し、要対応に戻す（カードに回答が表示される）
//      → タスクも自動で完了にする（取り下げた時も完了にする）
//   ③ 回答済みのQ&Aは cw_server/qa_recent（最新40件）にもためる（質問リストの表示・仕分け・改善案の分析用。返信作成には渡さない）
//   カードの表示用に、ルームの最新の質問を cw_rooms/{アカウント}_{ルームID} の question にも入れる
// ==============================
const QA_KEEP = 40;

function questionRoomOf(cfg) {
  const q = String(cfg.questionRoomId || "").replace(/[^0-9]/g, "");
  if (q) return q;
  return String(cfg.internalRoomIds || "").split(/[,、\s]+/).filter(x => /^\d+$/.test(x))[0] || "";
}

// 質問の宛先（渡辺さん）
//   ⚙️の「質問の宛先」があればそれを使う。空欄なら、質問ルームのメンバーのうち
//   自社アカウント（ラクロジスタッフ・松下）以外が1人だけの時、その人を宛先にする（渡辺さんとの1対1のルームなど）
//   決められない時は { id: "", reason } を返す（質問は送るが、タスクは作れない）
async function questionTarget(qRoom, cfg, order, tokenOf) {
  const setId = String(cfg.questionToId || "").replace(/[^0-9]/g, "");
  let members = null;
  for (const acc of order) {
    try { members = await getMembersCached(tokenOf(acc), qRoom); break; } catch (e) {}
  }
  if (setId) {
    const m = (members || []).find(x => String(x.account_id) === setId);
    return { id: setId, name: m ? String(m.name || "") : "" };
  }
  if (!members) {
    return { id: "", reason: "質問ルームのメンバーを確認できなかったため、タスクを作れませんでした。⚙️の「質問の宛先」に渡辺さんのアカウントIDを入れてください" };
  }
  const owners = await getOwnerIds();
  const others = members.filter(x => owners.indexOf(String(x.account_id)) === -1);
  if (others.length === 1) return { id: String(others[0].account_id), name: String(others[0].name || "") };
  return {
    id: "",
    reason: others.length
      ? "質問ルームに自社アカウント以外のメンバーが" + others.length + "人いて、宛先を決められませんでした。⚙️の「質問の宛先」に渡辺さんのアカウントIDを入れてください"
      : "質問ルームに渡辺さんが見つかりませんでした。⚙️の「質問の宛先」に渡辺さんのアカウントIDを入れてください"
  };
}

async function nextQuestionNo() {
  const ref = db.collection("cw_server").doc("question_seq");
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const n = (snap.exists ? Number(snap.get("n")) || 0 : 0) + 1;
    tx.set(ref, { n, updatedAt: nowSec() });
    return n;
  });
}

async function askQuestion(token, p) {
  // room_id が空なら「単独の質問」（チャットに結びつかない質問）
  const rid = p.room_id ? safeRid(p.room_id) : "";
  const cfg = await getAiConfig();
  const qRoom = questionRoomOf(cfg);
  if (!qRoom) throw new Error("質問を送る社内ルームが設定されていません（⚙️で設定できます）");
  const roomName = String(p.room_name || "").slice(0, 80) || (rid ? "" : "単独の質問");
  const context = String(p.context || "").slice(0, 8000);
  const by = String(p.by || "").slice(0, 40);
  let question = String(p.note || "").trim().slice(0, 1000);

  if (!question) {
    if (!context) throw new Error("聞きたいことを入力してください");
    question = (await callAI(
      "以下は、物流倉庫（自社）とお客様のチャットです。スタッフが返信する前に、責任者の渡辺さんに確認したいことを、"
      + "渡辺さんへの質問として1〜2文でまとめてください。社内向けなので挨拶や敬語の飾りは不要です。"
      + "チャットに書かれていないことは足さないでください。質問文だけを出力してください。\n\n"
      + "【ルーム】" + roomName + "\n【チャット（古い順。【自社】は自社の発言）】\n" + context,
      { timeoutMs: 40000 }
    )).slice(0, 500);
  }

  const no = await nextQuestionNo();
  const label = "Q-" + no;
  // お客様の連絡（自社が最後に発言した後の、お客様の発言をすべて。省略しない）
  //   カードの文は「名前: 本文」を空行でつないだ形。本文の中にも空行があるので、
  //   「名前: 」で始まらない段落は、前の発言の続きとしてつなげる
  //   （以前は空行で区切った最後の段落だけを使っていたため、「よろしくお願いいたします。」だけになることがあった）
  const msgList = [];
  context.split(/\n{2,}/).filter(s => s.trim()).forEach(part => {
    if (!msgList.length || /^(【自社】)?[^:\n]{1,40}: /.test(part)) msgList.push(part);
    else msgList[msgList.length - 1] += "\n" + part;
  });
  let lastMineIdx = -1;
  msgList.forEach((s, i) => { if (s.indexOf("【自社】") === 0) lastMineIdx = i; });
  let custMsgs = msgList.slice(lastMineIdx + 1);
  if (!custMsgs.length) custMsgs = msgList.filter(s => s.indexOf("【自社】") !== 0).slice(-1);
  const lastCust = custMsgs.join("\n\n");
  // 「名前: 本文」を名前と本文に分ける（カードの文の形）
  const split = s => { const m = s.match(/^([^:\n]{1,40}):\s*([\s\S]*)$/); return m ? { name: m[1].trim(), text: m[2] } : { name: "", text: s }; };
  const parts = custMsgs.map(split);
  const custName = Array.from(new Set(parts.map(x => x.name).filter(Boolean))).join("・");
  const custText = parts.map(x => x.text.replace(/\n{2,}/g, "\n").trim()).filter(Boolean).join("\n―\n");

  // 質問ルームのメンバーでないアカウント（松下アカウントなど）から聞いた時は、メンバーのアカウントで送る
  //   回答が届いたら、聞いたアカウント側のカードに戻す（p.account で記録）
  const order = [p.account].concat(Object.keys(ACCOUNTS).filter(a => a !== p.account));
  const tokenOf = acc => (acc === p.account ? token : getChatworkToken(acc));

  // 宛先（渡辺さん）を決める。⚙️で未設定でも、質問ルームのメンバーから自動で探す
  const target = await questionTarget(qRoom, cfg, order, tokenOf);
  const toLine = target.id ? "[To:" + target.id + "]" + (target.name ? target.name + "さん" : "") + "\n" : "";

  // チャットで読みやすい形：①聞きたいこと ②お客様の連絡（短く）③回答のしかた。区切りは [hr]
  const body = toLine
    + "[info][title]❓ " + label + "　" + (roomName || "単独の質問") + "[/title]"
    + "■ 聞きたいこと\n" + question
    + (custText ? "\n[hr]■ お客様の連絡" + (custName ? "（" + custName + "）" : "") + "\n" + custText : "")
    + "\n[hr]" + (by ? "質問者：" + by + "\n" : "")
    + "↩ このメッセージに「返信」で回答してください"
    + "[/info]";

  let posted = null, lastErr = null, postedBy = "";
  for (const acc of order) {
    try {
      const tk = acc === p.account ? token : getChatworkToken(acc);
      posted = await cw(tk, "post", "/rooms/" + qRoom + "/messages", { body, self_unread: "0" });
      postedBy = acc;
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!posted) throw new Error("質問ルームに送れませんでした（どのアカウントもそのルームのメンバーでない可能性があります）：" + (lastErr ? lastErr.message : ""));

  // タスクは作らない（タスクの追加・完了のお知らせでチャットが見づらくなるため。2026年12月）
  //   回答待ちはコックピットの ❓質問リスト で確認する
  const taskId = "", taskError = "";

  const now = nowSec();
  const data = {
    no, label, status: "open", account: p.account, roomId: rid, roomName,
    question, customerText: lastCust.slice(0, 1000), askedBy: by, askedAt: now,
    questionRoomId: qRoom, cwMessageId: String((posted && posted.message_id) || ""), postedBy,
    taskId, taskDone: false,
    answer: "", answeredBy: "", answeredAt: 0
  };
  await db.collection("cw_questions").doc("Q" + no).set(data);
  let later = null;
  if (rid) {
    try { await logWho(p.account, rid, "watanabe", lastCust, "ask"); } catch (e) { console.error(e); }
    await putRoomQuestion(p.account, rid, data);
    // 以前は「後で対応」へ移していたが、要対応の「確認待ち」に出す形に変更（2026年12月）
  }
  return { no, label, question, later, taskId, taskError };
}

// 質問タスクを完了にする
//   タスクを作ったアカウント（依頼者）で完了にし、だめならほかのアカウントでも試す。
//   失敗しても回答の処理は止めない（失敗した理由は cw_questions の taskError に残す）
async function completeQuestionTask(id, q) {
  if (!q || !q.taskId || q.taskDone) return;
  const tokens = [];
  const order = [q.postedBy].concat(Object.keys(ACCOUNTS).filter(a => a !== q.postedBy));
  order.forEach(a => { try { if (a && ACCOUNTS[a]) tokens.push(getChatworkToken(a)); } catch (e) {} });
  let lastErr = null;
  for (const tk of tokens) {
    try {
      await cw(tk, "put", "/rooms/" + q.questionRoomId + "/tasks/" + q.taskId + "/status", { body_status: "done" });
      await db.collection("cw_questions").doc(id).set({ taskDone: true, taskDoneAt: nowSec() }, { merge: true });
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  const msg = lastErr ? lastErr.message : "トークンがありません";
  console.error("質問タスク（" + (q.label || id) + "）を完了にできませんでした: " + msg);
  try { await db.collection("cw_questions").doc(id).set({ taskError: msg.slice(0, 300) }, { merge: true }); } catch (e) {}
}

// カード表示用：cw_rooms の questions.{番号} に1件ずつ入れる（1つのルームで複数の質問ができるように）
//   古い形（question に1件だけ）も、同じ番号なら一緒に書き換える
async function putRoomQuestion(account, roomId, q) {
  if (!roomId) return;
  const ref = db.collection("cw_rooms").doc(account + "_" + roomId);
  const data = { questions: { [String(q.no)]: roomQuestion(q) } };
  const snap = await ref.get();
  const old = snap.exists ? snap.get("question") : null;
  if (old && Number(old.no) === Number(q.no)) data.question = null;
  await ref.set(data, { merge: true });
}
async function removeRoomQuestion(account, roomId, no) {
  if (!roomId) return;
  const ref = db.collection("cw_rooms").doc(account + "_" + roomId);
  const snap = await ref.get();
  if (!snap.exists) return;
  const upd = { ["questions." + String(no)]: admin.firestore.FieldValue.delete() };
  const old = snap.get("question");
  if (old && Number(old.no) === Number(no)) upd.question = null;
  await ref.update(upd);
}

// カード表示用（cw_rooms に入れる分）
function roomQuestion(q) {
  return {
    no: q.no, label: q.label, status: q.status, question: String(q.question || "").slice(0, 300),
    answer: String(q.answer || "").slice(0, 1000), answeredBy: q.answeredBy || "", askedBy: q.askedBy || "",
    askedAt: q.askedAt || 0, answeredAt: q.answeredAt || 0
  };
}

// 質問ルームのメッセージから回答を探す
async function detectAnswers(qRoomId, msgs) {
  const snap = await db.collection("cw_questions").where("status", "==", "open").get();
  if (snap.empty) return;
  const open = [];
  snap.forEach(d => { const q = d.data(); if (q.questionRoomId === qRoomId) open.push({ id: d.id, q }); });
  if (!open.length) return;

  for (const { id, q } of open) {
    const hit = msgs.find(m => {
      const mid = String(m.message_id);
      const body = String(m.body || "");
      if (mid === q.cwMessageId || (m.send_time || 0) < (q.askedAt || 0)) return false;
      if (body.indexOf("[info][title]❓") !== -1) return false;   // ほかの質問の投稿
      // 質問メッセージへの「返信（↩）」だけを回答として扱う
      return !!(q.cwMessageId && body.indexOf("-" + q.cwMessageId + "]") !== -1 && /\[rp aid=\d+ to=\d+-\d+\]/.test(body));
    });
    if (!hit) continue;
    const answer = stripTags(String(hit.body).replace(/\[rp aid=\d+ to=\d+-\d+\][^\n]*\n?/, "")).trim().slice(0, 2000);
    const done = Object.assign({}, q, {
      status: "answered", answer: answer || "（本文なし）",
      answeredBy: (hit.account && hit.account.name) || "", answeredAt: hit.send_time || nowSec(),
      answerMessageId: String(hit.message_id)
    });
    // 二重に処理しないよう、まだ open の時だけ更新
    const ok = await db.runTransaction(async tx => {
      const ref = db.collection("cw_questions").doc(id);
      const cur = await tx.get(ref);
      if (!cur.exists || cur.get("status") !== "open") return false;
      tx.set(ref, done);
      return true;
    });
    if (!ok) continue;
    await completeQuestionTask(id, q);
    if (q.roomId) {   // 単独の質問（ルームなし）は、質問リストに回答が載るだけ
      await putRoomQuestion(q.account, q.roomId, done);
      try { await setLater(q.account, [q.roomId], false); } catch (e) {}
      // 要対応に戻す（「未対応に戻す」と同じ）
      await db.collection("cw_handled").doc(q.account + "_" + q.roomId).set({
        account: q.account, roomId: q.roomId, handledAt: 0, reopen: true, by: "渡辺さん回答", auto: false,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      await db.collection("cw_handled_log").add({
        account: q.account, roomId: q.roomId, roomName: q.roomName || "", action: "reopen", by: "渡辺さん回答 " + q.label,
        at: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    // Q&Aの蓄積（AI返信の参考用）
    const ref = db.collection("cw_server").doc("qa_recent");
    await db.runTransaction(async tx => {
      const s2 = await tx.get(ref);
      let list = [];
      try { list = JSON.parse((s2.exists && s2.get("json")) || "[]") || []; } catch (e) {}
      list = [{ no: q.no, roomId: q.roomId, roomName: q.roomName || "", q: String(q.question).slice(0, 300), a: done.answer.slice(0, 600), at: done.answeredAt }]
        .concat(list.filter(x => x.no !== q.no)).slice(0, QA_KEEP);
      tx.set(ref, { json: JSON.stringify(list), updatedAt: nowSec() });
    });
    cacheRemove("qa_recent");
  }
}

// 対応済み・送信して完了の時：回答済みの質問はカードから外す（質問リストには残る）
async function clearAnsweredQuestion(account, roomId) {
  try {
    const rid = String(roomId || "").replace(/[^0-9]/g, "");
    if (!rid || !ACCOUNTS[account]) return;
    const ref = db.collection("cw_rooms").doc(account + "_" + rid);
    const snap = await ref.get();
    if (!snap.exists) return;
    const upd = {};
    const q = snap.get("question");
    if (q && q.status === "answered") upd.question = null;
    const qs = snap.get("questions") || {};
    Object.keys(qs).forEach(k => { if (qs[k] && qs[k].status === "answered") upd["questions." + k] = admin.firestore.FieldValue.delete(); });
    if (Object.keys(upd).length) await ref.update(upd);
  } catch (e) {
    console.error("質問の表示を外せませんでした: " + e.message);
  }
}

// 質問リスト画面用
async function getQuestions() {
  const snap = await db.collection("cw_questions").where("status", "==", "open").get();
  const open = [];
  snap.forEach(d => {
    const q = d.data();
    open.push({ no: q.no, label: q.label, account: q.account, roomId: q.roomId, roomName: q.roomName, question: q.question, customerText: q.customerText, askedBy: q.askedBy, askedAt: q.askedAt });
  });
  open.sort((a, b) => a.askedAt - b.askedAt);
  return { open, answered: await loadQaRecent() };
}

// 質問の取り下げ（未回答の質問をやめる時）
async function closeQuestion(account, roomId, no) {
  const n = Number(no) || 0;
  if (!n) throw new Error("質問の番号がありません");
  const ref = db.collection("cw_questions").doc("Q" + n);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("質問が見つかりません");
  const q = snap.data();
  if (q.status === "open") await ref.set({ status: "cancelled", cancelledAt: nowSec() }, { merge: true });
  await completeQuestionTask("Q" + n, q);   // ChatworkのAPIではタスクを消せないので、完了にしておく
  if (q.roomId) await removeRoomQuestion(q.account, q.roomId, n);
  return { ok: true };
}

async function loadQaRecent() {
  const hit = cacheGet("qa_recent");
  if (hit) return hit;
  const list = await loadJsonDoc("qa_recent", []);
  const out = Array.isArray(list) ? list : [];
  cachePut("qa_recent", out, 60);
  return out;
}

// ==============================
// 要対応の仕分け（同期のときに、新しく届いたお客様の連絡をAIが3つに分ける）
//   none  … 返信不要（お礼・了解だけなど）→ まとめて対応済みにできる
//   easy  … 調べなくても返せる
//   check … 返信の前に確認が必要
//   迷ったときは check にする（返信が必要な連絡を「返信不要」にしないため）
// ==============================
const TRIAGE_PER_CALL = 5;           // 1回のAI呼び出しで判定するルーム数（少ないほど1件ずつ丁寧に読む）
const TRIAGE_MSGS = 10;              // 1ルームあたりAIに渡す直近のメッセージ数
const TRIAGE_CHARS = 600;            // 1メッセージあたりAIに渡す文字数
const TRIAGE_FIX_EXAMPLES = 30;
const TRIAGE_MAX_PER_SYNC = 15;
// 仕分けに使うモデル。精度をもっと上げたい時は "gpt-6-sol" に変える（料金は上がる）
const TRIAGE_MODEL = OPENAI_MODEL;
const TRIAGE_ROOM_EXAMPLES = 3;      // ルームごとに、そのルームで手で直した例を何件まで渡すか      // 1回の同期で仕分ける最大ルーム数（3回分を同時に）      // 手で直した仕分けを、お手本として何件渡すか
const TRIAGE_CATS = ["none", "easy", "check"];
// 要確認（check）の2次仕分け
const TRIAGE_SUBS = ["order", "ship", "bill", "trouble", "system", "shopee", "medicarry", "other"];
// Medicarry（link-shop様・株式会社Medi carry）のルームかどうか（ルーム名で判定）
//   要確認になったら、AIの判定にかかわらず medicarry に入れる（AIの取りこぼし防止）
const MEDICARRY_ROOM_RE = /medi\s*-?\s*carry|medicarry|medishopee|メディキャリー|link\s*-?\s*shop|linkshop|リンクショップ/i;
const isMedicarryRoom = name => MEDICARRY_ROOM_RE.test(String(name || ""));
// 種類をまとめた時の読み替え（以前の判定・AIが古い名前を返した時用）
//   request（作業の依頼）→ order（依頼）／ share（共有）→ other
function normSub(sub) {
  sub = String(sub || "");
  if (sub === "request") return "order";
  if (sub === "share") return "other";
  return TRIAGE_SUBS.indexOf(sub) === -1 ? "other" : sub;
}

// ===== 誰が答えられそうか（who）=====
//   staff=スタッフで対応可 / watanabe=渡辺さん判断 / engineer=エンジニア（要確認のときだけ）
//   線引きは決め打ちせず、実際の動き（渡辺さんに聞いた・聞かずに返した・Discordで聞いた・手で直した）を
//   cw_who_log に記録して、AIのお手本にする
const TRIAGE_WHO = ["staff", "watanabe", "engineer"];
const WHO_EXAMPLES = 25;
async function logWho(account, roomId, who, text, source) {
  const rid = String(roomId || "").replace(/[^0-9]/g, "");
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!rid || TRIAGE_WHO.indexOf(who) === -1 || !t) return;
  let sub = "";
  try {
    const snap = await db.collection("cw_rooms").doc(String(account) + "_" + rid).get();
    if (snap.exists) sub = snap.get("triage") === "check" ? (snap.get("triageSub") || "") : (snap.get("triage") || "");
  } catch (e) {}
  await db.collection("cw_who_log").add({
    account: String(account || ""), roomId: rid, who, text: t.slice(0, 400), sub, source: String(source || ""),
    at: admin.firestore.FieldValue.serverTimestamp()
  });
  whoCache.at = 0;
}
async function logStaffAnswered(account, roomId, text) {
  const rid = String(roomId || "").replace(/[^0-9]/g, "");
  if (!rid || !ACCOUNTS[account] || !String(text || "").trim()) return;
  const snap = await db.collection("cw_rooms").doc(account + "_" + rid).get();
  if (!snap.exists || snap.get("triage") !== "check") return;
  // このルームで渡辺さんに聞いた質問があれば、スタッフだけで答えた例にはしない
  const qs = Object.values(snap.get("questions") || {});
  const old = snap.get("question");
  if (qs.length || (old && old.status)) return;
  await logWho(account, rid, "staff", text, "sent");
}
async function fixWho(p) {
  const acc = String(p.account || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const rid = String(p.room_id || "").replace(/[^0-9]/g, "");
  const who = String(p.who || "");
  if (!acc || !rid || TRIAGE_WHO.indexOf(who) === -1) throw new Error("担当の指定が正しくありません");
  await db.collection("cw_rooms").doc(acc + "_" + rid).set({ triageWho: who, triageWhoFixed: true }, { merge: true });
  await logWho(acc, rid, who, p.text, "fix");
  return { ok: true };
}
// ===== お手本の記録（cw_who_log・cw_triage_fixes）の読み方 =====
//   以前：5分たつたびに最新300件を全部読み直していた（1日で約2.3万回の読み取り）
//   いま：サーバー起動直後だけ300件を読み、あとは「前回読んだものより新しい記録」だけを読む
//         （新しい記録がなければ1回分の読み取りで済む）
const EXAMPLE_KEEP = 300;
const EXAMPLE_REFRESH_MS = 5 * 60 * 1000;
async function refreshExamples(c) {
  if (c.docs && Date.now() - c.at < EXAMPLE_REFRESH_MS) return c.docs;
  if (!c.docs || !c.lastAt) {
    const snap = await db.collection(c.col).orderBy("at", "desc").limit(EXAMPLE_KEEP).get();
    c.docs = snap.docs.map(d => d.data());
  } else {
    const snap = await db.collection(c.col).where("at", ">", c.lastAt).orderBy("at", "desc").limit(EXAMPLE_KEEP).get();
    if (!snap.empty) c.docs = snap.docs.map(d => d.data()).concat(c.docs).slice(0, EXAMPLE_KEEP);
  }
  const top = c.docs.find(x => x && x.at);
  c.lastAt = top ? top.at : null;
  c.at = Date.now();
  return c.docs;
}

const whoCache = { col: "cw_who_log", at: 0, docs: null, lastAt: null };
async function loadWhoExamples(roomIds) {
  const res = { global: "", byRoom: {} };
  try {
    const docs = await refreshExamples(whoCache);
    const want = {};
    (roomIds || []).forEach(r => { want[r] = true; });
    const g = [];
    docs.forEach(x => {
      const line = "・「" + String(x.text || "").slice(0, 120) + "」" + (x.sub ? "（" + x.sub + "）" : "") + " → " + x.who
        + (x.source === "fix" ? "（スタッフが手で指定）" : x.source ? "（" + x.source + "）" : "");
      if (g.length < WHO_EXAMPLES) g.push(line);
      const rid = String(x.roomId || "");
      if (want[rid]) {
        res.byRoom[rid] = res.byRoom[rid] || [];
        if (res.byRoom[rid].length < 3) res.byRoom[rid].push(line);
      }
    });
    res.global = g.join("\n");
  } catch (e) {
    console.error("担当のお手本を読めませんでした: " + e.message);
  }
  return res;
}

async function triageRooms(targets) {
  const out = {};
  const examples = await loadTriageExamples(targets.map(t => String(t.rid)));
  examples.who = await loadWhoExamples(targets.map(t => String(t.rid)));
  try {
    const qa = await loadQaRecent();
    examples.qa = qa.slice(0, QA_KEEP).map(x => "・" + String(x.q || "").replace(/\s+/g, " ").slice(0, 100)).join("\n");
  } catch (e) { examples.qa = ""; }
  // おすすめ定型文の候補（10分キャッシュ。読めなくても仕分けは続ける）
  examples.tpls = cacheGet("pt:ai");
  if (!examples.tpls) {
    try { examples.tpls = ptForAi(await getPromptTemplates()); cachePut("pt:ai", examples.tpls, 600); }
    catch (e) { examples.tpls = []; console.error("定型文を読めませんでした: " + e.message); }
  }
  examples.used = examples.tpls.length ? await loadPromptExamples() : "";
  const chunks = [];
  for (let i = 0; i < targets.length; i += TRIAGE_PER_CALL) chunks.push(targets.slice(i, i + TRIAGE_PER_CALL));
  await Promise.all(chunks.map(async list => {
    try {
      Object.assign(out, await triageChunk(list, examples));
    } catch (e) {
      console.error("仕分けに失敗（次の同期でやり直します）: " + e.message);
    }
  }));
  return out;
}

// 手で直した仕分け（cw_triage_fixes）を、AIへのお手本として読む
//   全体のお手本（新しいものから TRIAGE_FIX_EXAMPLES 件）と、ルームごとのお手本（そのルームで直した例）
function fixLine(x) {
  const text = String(x.text || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (!text || TRIAGE_CATS.indexOf(x.cat) === -1) return "";
  // 以前のお手本の request・share は、いまの種類に読み替えて渡す（古い名前をAIに覚えさせないため）
  return "・「" + text + "」→ " + x.cat + (x.cat === "check" && x.sub ? "（" + normSub(x.sub) + "）" : "")
    + (x.before ? "　※AIは " + x.before + (x.beforeSub ? "（" + normSub(x.beforeSub) + "）" : "") + " と誤判定" : "");
}
// 読み込み回数を抑えるため、直した例は5分だけ使い回し、その後は新しい分だけ読む（refreshExamples）
const fixCache = { col: "cw_triage_fixes", at: 0, docs: null, lastAt: null };
async function loadTriageExamples(roomIds) {
  const res = { global: "", byRoom: {} };
  try {
    const docs = await refreshExamples(fixCache);
    const qs = { forEach: fn => docs.forEach(x => fn({ data: () => x })) };
    const want = {};
    (roomIds || []).forEach(r => { want[r] = true; });
    const global = [];
    qs.forEach(d => {
      const x = d.data();
      const line = fixLine(x);
      if (!line) return;
      if (global.length < TRIAGE_FIX_EXAMPLES) global.push(line);
      const rid = String(x.roomId || "");
      if (want[rid]) {
        res.byRoom[rid] = res.byRoom[rid] || [];
        if (res.byRoom[rid].length < TRIAGE_ROOM_EXAMPLES) res.byRoom[rid].push(line);
      }
    });
    res.global = global.join("\n");
  } catch (e) {
    console.error("仕分けのお手本を読めませんでした: " + e.message);
  }
  return res;
}

// 画面で仕分けを直した時：cw_rooms を直して、お手本として記録する
async function fixTriage(p) {
  const acc = String(p.account || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const rid = String(p.room_id || "").replace(/[^0-9]/g, "");
  const cat = String(p.cat || "");
  let sub = String(p.sub || "");
  if (!acc || !rid || TRIAGE_CATS.indexOf(cat) === -1) throw new Error("仕分けの指定が正しくありません");
  if (cat !== "check") sub = "";
  else sub = normSub(sub);
  const ref = db.collection("cw_rooms").doc(acc + "_" + rid);
  const snap = await ref.get();
  const cur = snap.exists ? snap.data() : {};
  await ref.set({ triage: cat, triageSub: sub, triageFixed: true, triageConf: "" }, { merge: true });
  await db.collection("cw_triage_fixes").add({
    account: acc, roomId: rid, roomName: String(p.room_name || cur.name || "").slice(0, 80),
    text: String(p.text || "").slice(0, 600),
    cat, sub, before: String(cur.triage || ""), beforeSub: String(cur.triageSub || ""),
    msgId: String(cur.lastMsgId || ""), by: String(p.by || "").slice(0, 40),
    at: admin.firestore.FieldValue.serverTimestamp()
  });
  fixCache.at = 0;   // 次の仕分けで読み直す
  return { ok: true };
}

// ===== おすすめ定型文 =====
//   仕分けと同じ呼び出しで選ばせると、判定することが多すぎて定型文選びが雑になるので、別の呼び出しにする
//   （同時に進めるので、仕分けの表示は遅くならない）
//   お手本：過去の返信で、スタッフが「伝えたいこと」に実際に入れた内容（ai_reply_logs）
const PT_LOG_KEEP = 40;
const PT_LOG_REFRESH_MS = 30 * 60 * 1000;   // 30分に1回、新しい記録だけ読む（読み取り回数を抑える）
const ptLogCache = { at: 0, docs: null, lastAt: null };
async function loadPromptExamples() {
  const c = ptLogCache;
  try {
    if (!c.docs || Date.now() - c.at >= PT_LOG_REFRESH_MS) {
      let q = db.collection("ai_reply_logs");
      if (c.lastAt) q = q.where("createdAt", ">", c.lastAt);
      const snap = await q.orderBy("createdAt", "desc").limit(PT_LOG_KEEP * 2).get();
      c.docs = snap.docs.map(d => d.data()).concat(c.docs || []).slice(0, PT_LOG_KEEP * 2);
      if (c.docs[0]) c.lastAt = c.docs[0].createdAt;
      c.at = Date.now();
    }
  } catch (e) {
    console.error("返信の記録を読めませんでした: " + e.message);
    if (!c.docs) return "";
  }
  const seen = {}, out = [];
  c.docs.forEach(x => {
    if (x.mode !== "reply" || x.status !== "generated" || out.length >= PT_LOG_KEEP) return;
    const said = stripTags(x.context).replace(/\s+/g, " ").slice(-160);   // 返信した相手のメッセージは会話の最後にある
    const prompt = String(x.customPrompt || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!said || !prompt || seen[said]) return;   // 作り直した時は、最後に使った指示だけ
    seen[said] = 1;
    out.push("・「" + said + "」→ " + prompt);
  });
  return out.join("\n");
}

async function suggestTemplates(blocks, tpls, used) {
  if (!tpls.length) return {};
  const system = "あなたは物流倉庫（発送代行）のカスタマーサポートの補佐です。届いたチャットへの返信で、担当者が使う定型文を選びます。\n"
    + "定型文は、担当者がAIに渡す「返信で伝える内容」のメモです。担当者は、おすすめの中から1つをタップして返信を作ります。\n\n"
    + "【選び方】\n"
    + "・ルームごとに、【未返信】の発言をまとめて読み、相手が何を求めているかをつかんでから、返信の内容に近い定型文を1〜3個、合う順に選ぶ\n"
    + "・担当者がまだ事実を確認していなくてよい。荷物の到着・在庫・出荷できるかなど、答えが分かれる用件は、ありえる返事をそれぞれ選ぶ（例：受領・本日発送／受領次第発送／荷物が見当たらない）\n"
    + "・〇〇などの空欄があっても、内容が合えば選んでよい\n"
    + "・すぐに答えられない質問・相談で、直接答える定型文がない時は、「確認して改めて連絡する」という内容の定型文を選ぶ\n"
    + "・会話の中で自社がすでに伝え終わっている内容は選ばない\n"
    + "・同じ単語が出てくるだけで、相手の用件と関係のない定型文は選ばない。お礼や了解だけで返信がいらない時は []\n"
    + (used ? "・【過去の返信】は、相手の発言と、その時に担当者が伝えた内容。似た用件があれば、その時の内容にいちばん近い定型文を先頭にする\n" : "")
    + "\n【定型文の一覧】\n" + tpls.map((t, i) => (i + 1) + "．" + t.name + "：" + t.text).join("\n")
    + (used ? "\n\n【過去の返信】\n" + used : "")
    + "\n\n【出力】次のJSONだけを返す。need は相手が求めていること（30文字以内）\n"
    + "{\"rooms\": [{\"id\": \"ルームID\", \"need\": \"...\", \"tpl\": [番号]}]}";
  const out = {};
  try {
    const text = await callAI("次のルームの返信に使う定型文を選んでください。\n\n" + blocks, { system, json: true, timeoutMs: 40000, tries: 1, model: TRIAGE_MODEL });
    const data = JSON.parse(String(text).replace(/^```(?:json)?\s*|\s*```$/g, ""));
    (Array.isArray(data.rooms) ? data.rooms : []).forEach(x => {
      out[String((x && x.id) || "").replace(/[^0-9]/g, "")] = ptPick(x && x.tpl, tpls);
    });
  } catch (e) { console.error("おすすめ定型文を選べませんでした: " + e.message); }   // 仕分けは続ける
  return out;
}

async function triageChunk(list, examples) {
  const fmt = t => new Date((t || 0) * 1000).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const blocks = list.map(t => {
    // 直近の分＋それより前の、未対応のスタッフの依頼
    const reqIds = new Set((t.staffReqs || []).map(m => String(m.message_id)));
    const msgs = t.msgs.filter((m, i) => i >= t.msgs.length - TRIAGE_MSGS || reqIds.has(String(m.message_id)));
    const isMine = t.isMineMsg || (m => t.mineIds.indexOf(String(m.account && m.account.account_id)) !== -1);
    let lastMineIdx = -1;
    msgs.forEach((m, i) => { if (isMine(m)) lastMineIdx = i; });
    const lines = msgs.map((m, i) => {
      const mine = isMine(m);
      const body = String(m.body || "");
      // 宛先のしるし（[To:]・返信）から、だれ宛てかを書き添える
      let to = "";
      if (!mine) {
        if (t.meId && (body.indexOf("[To:" + t.meId + "]") !== -1 || body.indexOf("[rp aid=" + t.meId + " ") !== -1)) to = "（宛先：自社）";
        else if (/\[toall\]/i.test(body)) to = "（宛先：全員）";
        else if (/\[To:\d+\]|\[rp aid=\d+ /.test(body)) to = "（宛先：自社以外の人）";
        if (reqIds.has(String(m.message_id))) to = "（自社スタッフからこちらへの連絡）";
      }
      const tag = mine ? "【自社】" : (i > lastMineIdx ? "【未返信】" : "");
      return "[" + fmt(m.send_time) + "] " + tag + ((m.account && m.account.name) || "") + to + "：" + stripTags(body).slice(0, TRIAGE_CHARS);
    }).join("\n");
    const roomEx = (examples && examples.byRoom && examples.byRoom[String(t.rid)]) || [];
    return "■ルームID:" + t.rid + "（" + t.name.slice(0, 40) + "）" + (t.internal ? "【社内ルーム】" : "") + "\n"
      + (roomEx.length ? "（このルームで以前スタッフが直した仕分け）\n" + roomEx.join("\n") + "\n" : "")
      + (examples && examples.who && examples.who.byRoom[String(t.rid)] ? "（このルームで、実際に誰が対応したか）\n" + examples.who.byRoom[String(t.rid)].join("\n") + "\n" : "")
      + lines;
  }).join("\n\n");

  const system = "あなたは物流倉庫（発送代行）のカスタマーサポートで、届いたチャットを仕分ける担当です。"
    + "各ルームの【未返信】の発言（自社が最後に発言した後に届いた、相手の発言すべて）をまとめて読み、こちらが何をすべきかを判定します。"
    + "最後の1件だけで判断しないこと（例：質問の後に「よろしくお願いします」が来ていても、質問が残っていれば返信が必要）。\n\n"
    + "【分類】\n"
    + "none：返信しなくてよい。次のどれかに当てはまる\n"
    + "　・【未返信】がすべて、お礼・了解・承知・挨拶・スタンプだけ、こちらの連絡への「確認しました」だけ\n"
    + "　・自社以外の人どうしのやり取りで、自社に何も求めていない（宛先：自社以外の人 で、自社への依頼がない）\n"
    + "　・システムの自動通知、定型のお知らせ、全員向けの周知で、自社がすることがない\n"
    + "　【未返信】に質問・依頼・報告・相談・期限のある連絡が1つでも含まれていれば none にしない\n"
    + "easy：倉庫や社内で調べなくても返信できる。受け取りのお礼、日程の承諾、決まっている手順の案内など（出荷・発送の依頼は easy にしない）\n"
    + "　・納品・入荷の連絡（倉庫あてに商品を送った・送る予定、入荷予定、納品書や数量の連絡）は、「承知しました、到着しましたら確認します」で返せるので easy\n"
    + "　・休業日や運用の変更のお知らせ、作業結果の報告など、ひとこと「承知しました」と返せば済む共有も easy\n"
    + "check：返信の前に確認や判断が必要。出荷・発送の依頼、在庫・入荷・出荷状況・追跡番号・料金・請求・破損・誤出荷・現物の確認、社内での相談が必要なもの\n"
    + "迷ったときは check にする。\n\n"
    + "【sub】check のときだけ、確認の種類を1つ選ぶ（check 以外は空文字）\n"
    + "order：倉庫や自社に何かをしてほしい依頼。次の2つをまとめて order にする\n"
    + "　・出荷・発送の依頼（No.や注文番号を挙げて「出荷してください」「発送お願いします」、再発送・追加発送の依頼、"
    + "依頼の言葉がなくても出荷してほしい注文の詳細（注文番号・商品・数量・お届け先）を送ってきたもの）\n"
    + "　・出荷以外の作業の依頼（検品・ラベル貼り・同梱物・梱包方法の指定・返送・FBA納品・在庫の移動や廃棄など）\n"
    + "ship：すでに出した荷物についての、出荷状況・発送日・追跡番号・配送状況・届かない（未着）の問い合わせ\n"
    + "bill：請求・料金・見積・支払い・請求書の問い合わせ\n"
    + "trouble：破損・誤出荷・数量違い・紛失・返品・クレームなどのトラブル\n"
    + "shopee：Shopeeの連携手続き（新規セラーのShopeeショップ連携・認証・連携のための設定や情報のやり取り、連携の手順についての質問や「連携できました／できません」の連絡など）\n"
    + "system：システム・ツール・ログイン・API・設定などの問い合わせ（Shopeeの連携手続きは shopee にする）\n"
    + "medicarry：Medicarry（株式会社Medi carry・link-shop様・medishopee）からの連絡、またはその件についての連絡（ルーム名や本文に Medi carry・メディキャリー・link-shop・medishopee が出てくるもの）。出荷・請求・トラブルなどの内容でも medicarry にする\n"
    + "other：上のどれにも当てはまらないもの（在庫・入荷状況の問い合わせ、相談など）\n"
    + "【社内ルーム】と書かれたルームは社内のスタッフどうしのルーム。社内の雑談・作業報告・連絡で自社（このアカウント）に何も求めていないものは none。自社あての依頼・質問は check か easy\n"
    + "（自社スタッフからこちらへの連絡）と書かれた発言は、同じ会社のスタッフがこのアカウントに頼んでいるもの。お礼・了解・完了報告だけなら none。"
    + "依頼・質問・確認のお願いが1つでもあれば、お客様とのやり取りに混ざっていても none にせず、point にはそのスタッフの依頼の内容を書く\n"
    + "ルームの中に「このルームで以前スタッフが直した仕分け」があれば、そのルームの傾向として強く参考にする\n"
    + "複数に当てはまるときは medicarry ＞ trouble ＞ shopee ＞ order ＞ bill ＞ ship ＞ system の順で優先する。\n"
    + "納品・入荷の連絡は短い文でも none にせず easy にする（受け取った旨を返すため）。"
    + "共有・お知らせでも、自社がすることも伝えることも何もないもの（全員向けの周知など）は none にする。\n\n"
    + "【point】相手が求めていることを40文字以内で。check のときは、確認すべきことを入れる（例：「入荷予定日の確認。在庫数を確認して回答」）。none のときは空でよい。\n\n"
    + "【出力】次のJSONだけを返す\n"
    + "{\"rooms\": [{\"id\": \"ルームID\", \"cat\": \"none|easy|check\", \"sub\": \"order|ship|bill|trouble|system|shopee|medicarry|other|\", \"who\": \"staff|watanabe|engineer|\", \"conf\": \"high|low\", \"point\": \"...\"}]}\n"
    + "conf：判定に自信があれば high、文が短い・意図があいまい・どちらとも取れるときは low";

  const g = examples && examples.global;
  const wg = examples && examples.who && examples.who.global;
  const qa = examples && examples.qa;
  const tpls = (examples && examples.tpls) || [];
  const sys = system
    + "\n\n【who】check のときだけ、誰が答えられそうかを1つ選ぶ（check 以外は空文字）\n"
    + "staff：スタッフだけで返信できる。決まった手順の案内、受付・受領の返事、調べれば事実がわかるもの、"
    + "または下の「渡辺さんが過去に答えた質問」と同じような内容のもの\n"
    + "watanabe：責任者の渡辺さんの判断が要る。料金・請求・補償・お断り・例外対応・新しい条件・約束が必要なもの。迷ったら watanabe\n"
    + "engineer：システムの不具合・仕様・連携のエラーなど、エンジニアに聞く必要があるもの\n"
    + "「実際に誰が対応したか」のお手本があれば、それを最優先で参考にする（ask=渡辺さんに聞いた / sent=聞かずに返した / discord=エンジニアに聞いた）"
    + (qa ? "\n\n【渡辺さんが過去に答えた質問（同じような質問は staff で答えられる）】\n" + qa : "")
    + (wg ? "\n\n【お手本：実際に誰が対応したか】\n" + wg : "")
    + (g ? "\n\n【お手本：以前スタッフが手で直した仕分け（同じような連絡は同じように分ける）】\n" + g : "");
  const [text, picked] = await Promise.all([
    callAI("次のルームを仕分けてください。\n\n" + blocks, { system: sys, json: true, timeoutMs: 40000, tries: 1, model: TRIAGE_MODEL }),
    suggestTemplates(blocks, tpls, examples && examples.used)
  ]);
  let data;
  try { data = JSON.parse(String(text).replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch (e) { throw new Error("仕分け結果を読み取れませんでした"); }
  const ids = new Set(list.map(t => t.rid));
  const nameOf = {};
  const staffAsk = {};
  list.forEach(t => {
    nameOf[t.rid] = t.name || "";
    staffAsk[t.rid] = (t.staffReqs || []).some(m => looksLikeAsk(m.body));
  });
  const res = {};
  (Array.isArray(data.rooms) ? data.rooms : []).forEach(x => {
    const id = String((x && x.id) || "").replace(/[^0-9]/g, "");
    let cat = String((x && x.cat) || "").trim();
    if (!ids.has(id) || TRIAGE_CATS.indexOf(cat) === -1) return;
    let sub = String((x && x.sub) || "").trim();
    let conf = String((x && x.conf) || "").trim() === "low" ? "low" : "high";
    // スタッフの依頼・質問の言い回しがあるのに「返信不要」になった時は、見落とし防止のため要確認（依頼）に上げる
    if (cat === "none" && staffAsk[id]) { cat = "check"; sub = "order"; conf = "low"; }
    // 自信のない「返信不要」は、見落とし防止のため要確認に上げる
    if (cat === "none" && conf === "low") { cat = "check"; sub = "other"; }
    if (cat !== "check") sub = "";
    else sub = normSub(sub);
    if (cat === "check" && isMedicarryRoom(nameOf[id])) sub = "medicarry";   // Medicarryのルームは必ず medicarry
    let who = String((x && x.who) || "").trim();
    if (cat !== "check") who = "";
    else if (TRIAGE_WHO.indexOf(who) === -1) who = "watanabe";
    res[id] = { cat, sub, conf, who, point: String(x.point || "").replace(/\s+/g, " ").trim().slice(0, 60), tpl: cat === "none" ? [] : picked[id] || [] };
  });
  return res;
}

// ==============================
// 合言葉ログイン（Firestoreの通行証を発行）
//   ※ Cloud Functions のサービスアカウントに「サービス アカウント トークン作成者」の権限が必要
// ==============================
async function getFirebaseToken(p) {
  const gen = Number(process.env.AUTH_GEN || 1);
  const dev = String(p.device_id || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "unknown";
  const token = await admin.auth().createCustomToken("cockpit_" + dev, { cockpit: true, gen });
  return { token, gen };
}

// ==============================
// LINE公式アカウント（Messaging API）
//   届いたメッセージは Webhook（lineWebhook）で受け取り、Chatworkと同じ形で Firestore に保存する
//     cw_rooms/line_{ルームID}        … 要対応の判定に使う情報（Chatworkと同じ項目）＋ needTriage（仕分け待ち）
//     本文コレクション/line_{ルームID} … メッセージ（最新 LINE_MSG_KEEP 件）
//   ルームIDは画面の仕組みに合わせて数字にする（LINE_ROOM_BASE ＋ 連番）
//   自社（こちらから送ったメッセージ）の account_id は LINE_SELF_ID
// ==============================
const LINE_API = "https://api.line.me";
const LINE_ROOM_BASE = 900000000000;
const LINE_SELF_ID = "1";
const LINE_SELF_NAME = "LOGEX（LINE）";
const LINE_MSG_KEEP = 100;
const LINE_BODY_MAX = 2000;
const LINE_REPLY_WINDOW_MS = 50 * 1000;   // 届いてすぐの返信は無料の「応答メッセージ」で送る（それ以降はプッシュ）

// チャネルID（秘密ではないのでここに書く。functions/.env の LINE_CHANNEL_ID があればそちらを使う）
const LINE_CHANNEL_ID_DEFAULT = "2010916424";

// 送信などに使うトークン：チャネルIDとチャネルシークレットから自動で取得（15分有効。14分だけ使い回す）
//   長期のチャネルアクセストークンを発行・保管しなくてよい
async function lineToken() {
  const hit = cacheGet("line_token");
  if (hit) return hit;
  const secret = LINE_CHANNEL_SECRET.value();
  if (!secret) throw new Error("LINEのチャネルシークレット（LINE_CHANNEL_SECRET）が登録されていません");
  const res = await fetch(LINE_API + "/oauth2/v3/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: String(process.env.LINE_CHANNEL_ID || LINE_CHANNEL_ID_DEFAULT),
      client_secret: secret
    }).toString()
  });
  const text = await res.text();
  if (!res.ok) throw new Error("LINEのトークンを取得できませんでした (" + res.status + "): " + text.slice(0, 200));
  const data = JSON.parse(text);
  if (!data.access_token) throw new Error("LINEのトークンを取得できませんでした");
  cachePut("line_token", data.access_token, Math.max(60, Math.min(840, (Number(data.expires_in) || 900) - 60)));
  return data.access_token;
}

async function lineApi(method, path, body) {
  const token = await lineToken();
  const opt = { method, headers: { Authorization: "Bearer " + token } };
  if (body) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
  const res = await fetch(LINE_API + path, opt);
  const text = await res.text();
  if (!res.ok) throw new Error("LINE API エラー (" + res.status + "): " + text.slice(0, 300));
  return text ? JSON.parse(text) : {};
}

// LINEの相手（友だち・グループ）→ 画面用のルームID。初めての相手には連番で作る
function lineKeyOf(src) {
  if (!src) return null;
  if (src.type === "group" && src.groupId) return { key: "g_" + src.groupId, type: "group", lineId: src.groupId };
  if (src.type === "room" && src.roomId) return { key: "r_" + src.roomId, type: "room", lineId: src.roomId };
  if (src.userId) return { key: "u_" + src.userId, type: "user", lineId: src.userId };
  return null;
}
async function lineRoomFor(k) {
  const ref = db.collection("line_users").doc(k.key);
  const snap = await ref.get();
  if (snap.exists && snap.get("roomId")) return snap.data();
  return db.runTransaction(async tx => {
    const s = await tx.get(ref);
    if (s.exists && s.get("roomId")) return s.data();
    const cref = db.collection("cw_server").doc("line_counter");
    const c = await tx.get(cref);
    const n = (c.exists ? Number(c.get("n")) || 0 : 0) + 1;
    const data = { key: k.key, type: k.type, lineId: k.lineId, roomId: String(LINE_ROOM_BASE + n), createdAt: nowSec() };
    tx.set(cref, { n });
    tx.set(ref, data);
    tx.set(db.collection("line_rooms").doc(data.roomId), { key: k.key, type: k.type, lineId: k.lineId });
    return data;
  });
}

// 相手の名前・アイコン（1日1回だけLINEに聞き直す）
async function lineRefreshProfile(room) {
  if (room.name && Date.now() - (room.profAt || 0) < 86400000) return room;
  let name = room.name || "", pic = room.pic || "";
  try {
    if (room.type === "group") {
      const g = await lineApi("GET", "/v2/bot/group/" + encodeURIComponent(room.lineId) + "/summary");
      name = g.groupName || name || "LINEグループ"; pic = g.pictureUrl || pic;
    } else if (room.type === "room") {
      name = name || "LINEトークルーム";
    } else {
      const u = await lineApi("GET", "/v2/bot/profile/" + encodeURIComponent(room.lineId));
      name = u.displayName || name || "LINEの友だち"; pic = u.pictureUrl || pic;
    }
  } catch (e) {
    console.error("LINEのプロフィールを取得できませんでした: " + e.message);
    name = name || "LINEの友だち";
  }
  const upd = { name, pic, profAt: Date.now() };
  await db.collection("line_users").doc(room.key).set(upd, { merge: true });
  return Object.assign({}, room, upd);
}

// グループの中で発言した人の名前（6時間キャッシュ）
async function lineMemberName(room, userId) {
  if (!userId) return "";
  if (room.type === "user") return room.name || "";
  const key = "line_member_" + room.lineId + "_" + userId;
  const hit = cacheGet(key);
  if (hit) return hit;
  let name = "";
  try {
    const path = room.type === "group"
      ? "/v2/bot/group/" + encodeURIComponent(room.lineId) + "/member/" + encodeURIComponent(userId)
      : "/v2/bot/room/" + encodeURIComponent(room.lineId) + "/member/" + encodeURIComponent(userId);
    name = (await lineApi("GET", path)).displayName || "";
  } catch (e) {}
  cachePut(key, name || "メンバー", 21600);
  return name || "メンバー";
}

// 相手の発言者ID（画面の仕組みに合わせて数字にする）
function lineSenderId(room, userId) {
  if (room.type === "user" || !userId) return String(room.roomId);
  return String(parseInt(crypto.createHash("sha1").update(String(userId)).digest("hex").slice(0, 12), 16));
}

// LINEのメッセージ → 画面に出す本文
function lineBodyOf(msg) {
  switch (msg.type) {
    case "text": return String(msg.text || "");
    case "sticker": return "（スタンプ）";
    case "image": return "（画像）※内容はLINE公式アカウントのアプリで確認してください";
    case "video": return "（動画）※内容はLINE公式アカウントのアプリで確認してください";
    case "audio": return "（音声）※内容はLINE公式アカウントのアプリで確認してください";
    case "file": return "（ファイル：" + String(msg.fileName || "") + "）※内容はLINE公式アカウントのアプリで確認してください";
    case "location": return "（位置情報）" + [msg.title, msg.address].filter(Boolean).join(" ");
    default: return "（" + String(msg.type || "メッセージ") + "）";
  }
}

// メッセージを1件追加して、要対応の判定に使う情報を更新（同時に届いても取りこぼさないようトランザクション）
async function lineAppend(rid, m, fromCustomer, name) {
  const msgRef = db.collection(msgCollection()).doc(LINE_ACC + "_" + rid);
  const roomRef = db.collection("cw_rooms").doc(LINE_ACC + "_" + rid);
  await db.runTransaction(async tx => {
    const [ms, rs] = await Promise.all([tx.get(msgRef), tx.get(roomRef)]);
    let msgs = (ms.exists && Array.isArray(ms.get("messages"))) ? ms.get("messages") : [];
    if (msgs.some(x => String(x.message_id) === String(m.message_id))) return;   // 同じメッセージが2回届いた時
    msgs.push(m);
    msgs.sort((a, b) => (a.send_time || 0) - (b.send_time || 0));
    msgs = msgs.slice(-LINE_MSG_KEEP);
    const last = msgs[msgs.length - 1];
    let lastMineIdx = -1;
    msgs.forEach((x, i) => { if (String(x.account && x.account.account_id) === LINE_SELF_ID) lastMineIdx = i; });
    const cur = rs.exists ? rs.data() : {};
    const t = last.send_time || nowSec();
    const meta = {
      account: LINE_ACC, roomId: String(rid), name: name || cur.name || "LINE",
      lastUpdate: t, msgUpdate: t, lastMsgId: String(last.message_id), lastMsgTime: t,
      lastMine: lastMineIdx === msgs.length - 1,
      custTimes: msgs.slice(lastMineIdx + 1).map(x => x.send_time || 0).slice(0, 20),
      unread: fromCustomer ? (Number(cur.unread) || 0) + 1 : 0
    };
    if (fromCustomer) meta.needTriage = true;
    tx.set(roomRef, meta, { merge: true });
    tx.set(msgRef, { account: LINE_ACC, roomId: String(rid), lastMsgId: meta.lastMsgId, msgUpdate: t, messages: msgs }, { merge: true });
  });
}

// Webhookの1件分
async function lineHandleEvent(ev) {
  const k = lineKeyOf(ev.source);
  if (!k) return;
  if (ev.type !== "message" && ev.type !== "follow") return;   // 友だち追加はルームだけ作る（要対応には出さない）
  let room = await lineRoomFor(k);
  room = await lineRefreshProfile(room);
  if (ev.type === "follow") {
    await db.collection("cw_rooms").doc(LINE_ACC + "_" + room.roomId).set({ account: LINE_ACC, roomId: room.roomId, name: room.name }, { merge: true });
    return;
  }
  const msg = ev.message || {};
  const userId = ev.source && ev.source.userId;
  const m = {
    message_id: String(msg.id || ev.webhookEventId || Date.now()).replace(/[^0-9]/g, "") || String(Date.now()),
    send_time: Math.floor((ev.timestamp || Date.now()) / 1000),
    body: lineBodyOf(msg).slice(0, LINE_BODY_MAX),
    account: {
      account_id: lineSenderId(room, userId),
      name: room.type === "user" ? room.name : await lineMemberName(room, userId),
      avatar_image_url: room.type === "user" ? (room.pic || "") : ""
    }
  };
  if (msg.quoteToken) m.quoteToken = String(msg.quoteToken);
  await lineAppend(room.roomId, m, true, room.name);
  // すぐ返信する時のために、応答用のトークンを覚えておく（1回だけ・短時間だけ使える）
  if (ev.replyToken) {
    await db.collection("line_users").doc(room.key).set({ replyToken: ev.replyToken, replyAt: ev.timestamp || Date.now(), replyUsed: false }, { merge: true });
  }
}

// 同じLINE公式アカウントを使っているほかのシステムにも、届いたものをそのまま転送する
//   （Webhook URLは1つしか登録できないため。署名ごと転送するので、転送先の修正は不要）
//   転送先を変える時は functions/.env の LINE_FORWARD_URLS（カンマ区切り）で上書きできる
const LINE_FORWARD_URLS_DEFAULT = "https://mercari-fulfill-production.up.railway.app/api/line/webhook";   // メルカリ発送代行のシステム
async function lineForward(raw, sig) {
  const urls = String(process.env.LINE_FORWARD_URLS ?? LINE_FORWARD_URLS_DEFAULT).split(/[,\s]+/).filter(u => /^https:\/\//.test(u));
  await Promise.allSettled(urls.map(async url => {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-line-signature": sig },
        body: raw,
        signal: AbortSignal.timeout(10000)
      });
      if (!r.ok) console.error("LINEの転送先がエラーを返しました: " + url + " (" + r.status + ")");
    } catch (e) {
      console.error("LINEの転送に失敗: " + url + " " + e.message);
    }
  }));
}

exports.lineWebhook = onRequest(
  { region: REGION, secrets: [APP_SECRET, LINE_CHANNEL_SECRET], timeoutSeconds: 60, memory: "256MiB" },
  async (req, res) => {
    if (req.method !== "POST") { res.status(200).send("ok"); return; }
    // LINEから届いたものか確認（署名のチェック）
    const secret = LINE_CHANNEL_SECRET.value();
    const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    const sig = String(req.get("x-line-signature") || "");
    const expect = secret ? crypto.createHmac("sha256", secret).update(raw).digest("base64") : "";
    if (!secret || !sig || sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) {
      res.status(401).send("bad signature");
      return;
    }
    let body = {};
    try { body = JSON.parse(raw.toString("utf8")); } catch (e) {}
    const forwarding = lineForward(raw, sig);   // ほかのシステムへの転送（コックピットの保存と同時に進める）
    for (const ev of (Array.isArray(body.events) ? body.events : [])) {
      try { await lineHandleEvent(ev); } catch (e) { console.error("LINEのメッセージの保存に失敗: " + e.message); }
    }
    await forwarding;
    res.status(200).send("ok");   // 「検証」ボタン（イベントなし）にも 200 を返す
  }
);

// 定期同期の最後に：仕分け待ちのトークをAIで仕分ける（Chatworkと同じ仕分け）
//   仕分け待ちの確認は3分に1回だけ（毎分だと、0件でも1日約1,400回の読み取りになるため）
//   ※ メッセージ自体は届いた時点で画面に出る。遅れるのは仕分けの表示だけ（最大3分）
const LINE_TRIAGE_EVERY_SEC = 180;
let lineTriageCheckedAt = 0;
async function syncLine() {
  const now = nowSec();
  const checkTriage = now - lineTriageCheckedAt >= LINE_TRIAGE_EVERY_SEC;
  if (checkTriage) lineTriageCheckedAt = now;
  const snap = checkTriage
    ? await db.collection("cw_rooms").where("account", "==", LINE_ACC).where("needTriage", "==", true).limit(TRIAGE_MAX_PER_SYNC).get()
    : { empty: true };
  if (!snap.empty) {
    const msgCol = msgCollection();
    const isMineMsg = m => String(m.account && m.account.account_id) === LINE_SELF_ID;
    const targets = [];
    for (const d of snap.docs) {
      const meta = d.data();
      const rid = String(meta.roomId);
      const ms = await db.collection(msgCol).doc(LINE_ACC + "_" + rid).get();
      const msgs = ms.exists && Array.isArray(ms.get("messages")) ? ms.get("messages") : [];
      if (!msgs.length || meta.lastMine) { await d.ref.set({ needTriage: false }, { merge: true }); continue; }
      targets.push({ rid, name: meta.name || "", msgs, mineIds: [LINE_SELF_ID], meId: "", isMineMsg, internal: false, forId: String(meta.lastMsgId || "") });
    }
    if (targets.length) {
      const results = await triageRooms(targets);
      await Promise.all(targets.map(async t => {
        const r = results[t.rid];
        if (!r) return;   // 失敗したものは次の同期でもう一度
        const roomRef = db.collection("cw_rooms").doc(LINE_ACC + "_" + t.rid);
        const msgRef = db.collection(msgCol).doc(LINE_ACC + "_" + t.rid);
        await db.runTransaction(async tx => {
          const cur = await tx.get(roomRef);
          // 仕分け中に新しいメッセージが届いていたら、次の同期でもう一度仕分ける
          const same = cur.exists && String(cur.get("lastMsgId") || "") === t.forId;
          const upd = { triage: r.cat, triageSub: r.sub, triageConf: r.conf, triageFixed: false, triageFor: t.forId };
          if (same) upd.needTriage = false;
          tx.set(roomRef, upd, { merge: true });
          tx.set(msgRef, { triagePoint: r.point, triageTpl: r.tpl, triageFor: t.forId }, { merge: true });
        });
      }));
    }
  }
  // 画面は「同期が10分以内に動いているか」で Firestore の情報を使うので、5分に1回記録する
  const last = syncStatusMem[LINE_ACC] || {};
  if (now - (last.at || 0) >= 300) {
    await db.collection("cw_sync_status").doc(LINE_ACC).set({ account: LINE_ACC, lastRunAt: now, pending: 0, lastError: "" }, { merge: true });
    syncStatusMem[LINE_ACC] = { at: now };
  }
}

// ---------- 画面からの操作（アカウントが「line」の時） ----------
async function lineRoomsList() {
  const snap = await db.collection("cw_rooms").where("account", "==", LINE_ACC).get();
  return snap.docs.map(d => d.data()).map(d => ({
    room_id: Number(d.roomId), name: d.name || "LINE", unread_num: Number(d.unread) || 0, last_update_time: d.lastUpdate || 0
  }));
}
async function lineMsgs(rid) {
  const ms = await db.collection(msgCollection()).doc(LINE_ACC + "_" + rid).get();
  return ms.exists && Array.isArray(ms.get("messages")) ? ms.get("messages") : [];
}
async function lineLatest(roomIds, count) {
  const latest = {};
  await inChunks(onlyIds(roomIds), 25, async id => {
    try { latest[id] = { messages: (await lineMsgs(id)).slice(-(count || LATEST_COUNT)) }; }
    catch (e) { latest[id] = { error: "取得失敗" }; }
  });
  return latest;
}
async function lineMarkRead(roomIds) {
  const ids = onlyIds(roomIds);
  await commitWrites(ids.map(id => wPatch("cw_rooms", LINE_ACC + "_" + id, { unread: 0 })));
  return { ok: ids.length, ng: 0 };
}

// 送信：届いてすぐなら応答メッセージ（無料）、それ以外はプッシュメッセージ
async function lineSend(roomId, body) {
  const rid = safeRid(roomId);
  const rs = await db.collection("line_rooms").doc(rid).get();
  if (!rs.exists) throw new Error("LINEの送り先が見つかりません");
  const rec = rs.data();
  let text = String(body || "");
  // 画面の「〇〇さんのメッセージへの返信として送る」→ LINEの引用返信にする
  let quoteToken = "", rpTag = "";
  const rp = text.match(/^\[rp aid=\d+ to=\d+-(\d+)\][^\n]*\n?/);
  if (rp) {
    rpTag = rp[0];
    text = text.slice(rp[0].length);
    const hit = (await lineMsgs(rid)).find(x => String(x.message_id) === rp[1]);
    if (hit && hit.quoteToken) quoteToken = hit.quoteToken;
  }
  text = text.replace(/\[To:\d+\][^\n]*\n?/g, "").replace(/\[\/?(?:info|title|code|hr)\]/g, "").trim();
  if (!text) throw new Error("送信する本文が空です");
  if (text.length > 5000) throw new Error("LINEで送れるのは5000文字までです");
  const msg = { type: "text", text };
  if (quoteToken) msg.quoteToken = quoteToken;

  let sent = null, via = "push";
  const uref = db.collection("line_users").doc(rec.key);
  const u = (await uref.get()).data() || {};
  if (u.replyToken && !u.replyUsed && Date.now() - (u.replyAt || 0) < LINE_REPLY_WINDOW_MS) {
    await uref.set({ replyUsed: true }, { merge: true });
    try { sent = await lineApi("POST", "/v2/bot/message/reply", { replyToken: u.replyToken, messages: [msg] }); via = "reply"; }
    catch (e) { sent = null; }
  }
  if (!sent) sent = await lineApi("POST", "/v2/bot/message/push", { to: rec.lineId, messages: [msg] });
  const id = String((sent.sentMessages && sent.sentMessages[0] && sent.sentMessages[0].id) || Date.now()).replace(/[^0-9]/g, "");
  await lineAppend(rid, {
    message_id: id, send_time: nowSec(), body: (rpTag + text).slice(0, LINE_BODY_MAX),
    account: { account_id: LINE_SELF_ID, name: LINE_SELF_NAME, avatar_image_url: "" }
  }, false);
  return { success: true, via };
}

// LINE公式アカウントのチャット画面（ブラウザ版）でこのトークを開くURL
//   友だち（1対1）は、そのトークを直接開く。グループや、うまく作れない時はチャット画面のトップ
async function lineChatUrl(roomId) {
  const top = "https://chat.line.biz/";
  try {
    const rs = await db.collection("line_rooms").doc(safeRid(roomId)).get();
    if (!rs.exists || rs.get("type") !== "user") return top;
    let botId = cacheGet("line_bot_id");
    if (!botId) {
      botId = String((await lineApi("GET", "/v2/bot/info")).userId || "");
      if (botId) cachePut("line_bot_id", botId, 86400);
    }
    return botId ? top + encodeURIComponent(botId) + "/chat/" + encodeURIComponent(rs.get("lineId")) : top;
  } catch (e) {
    console.error("LINEのチャット画面のURLを作れませんでした: " + e.message);
    return top;
  }
}

async function handleLineAction(action, p) {
  if (action === "get_todo_bundle" || action === "get_unread_bundle") {
    const handled = p.handled || {};
    const baseline = Number(p.baseline) || 0;
    const rooms = await lineRoomsList();
    const cands = rooms.filter(r => {
      const rid = String(r.room_id);
      const eff = Object.prototype.hasOwnProperty.call(handled, rid) ? Number(handled[rid]) || 0 : (r.unread_num > 0 ? 0 : baseline);
      return (r.last_update_time || 0) > eff;
    }).slice(0, TODO_MAX_FETCH);
    const [latest, later] = await Promise.all([lineLatest(cands.map(r => r.room_id)), getLater(LINE_ACC)]);
    return { rooms, latest, later };
  }
  if (action === "get_rooms") return { rooms: await lineRoomsList() };
  if (action === "get_later") return { later: await getLater(LINE_ACC) };
  if (action === "set_later") return { later: await setLater(LINE_ACC, p.room_ids, p.on !== false) };
  if (action === "get_later_bundle") {
    const later = await getLater(LINE_ACC);
    return { rooms: await lineRoomsList(), later, latest: await lineLatest(later) };
  }
  if (action === "get_latest_messages") return { latest: await lineLatest(p.room_ids) };
  if (action === "get_room_data") return { messages: await lineMsgs(safeRid(p.room_id)), members: [] };
  if (action === "get_members") return { members: [] };
  if (action === "get_reply_refs") {
    const out = {};
    for (const r of (Array.isArray(p.refs) ? p.refs : []).slice(0, 20)) {
      const rid = String((r && r.room_id) || "").replace(/[^0-9]/g, ""), mid = String((r && r.message_id) || "").replace(/[^0-9]/g, "");
      if (!rid || !mid) continue;
      const m = (await lineMsgs(rid)).find(x => String(x.message_id) === mid);
      out[rid + "-" + mid] = m ? { name: (m.account && m.account.name) || "", body: stripTags(m.body).slice(0, 300), time: m.send_time || 0 }
        : { error: "返信先のメッセージが見つかりませんでした" };
    }
    return { refs: out };
  }
  if (action === "mark_read") return await lineMarkRead([p.room_id]);
  if (action === "mark_read_batch") return await lineMarkRead(p.room_ids);
  if (action === "send_message") {
    const result = await lineSend(p.room_id, p.body);
    await markSentFromCockpit(p.room_id, p.body);
    if (p.done) {
      await lineMarkRead([p.room_id]);
      result.later = await setLater(LINE_ACC, [p.room_id], false);
    }
    return result;
  }
  if (action === "upload_file") throw new Error("LINEへのファイル送信には、まだ対応していません（LINE公式アカウントのアプリから送ってください）");
  if (action === "edit_message" || action === "delete_message") throw new Error("LINEでは、送ったメッセージの編集・削除はできません");
  if (action === "get_room_file") throw new Error("LINEのファイルは、LINE公式アカウントのアプリで確認してください");
  if (action === "ask_question") throw new Error("LINEのトークから渡辺さんに聞く機能は、まだ対応していません");
  if (action === "sync_now") return { synced: true, later: await getLater(LINE_ACC) };
  if (action === "get_chat_url") return { url: await lineChatUrl(p.room_id) };
  if (action === "fix_triage") return await fixTriage(p);
  if (action === "fix_who" || action === "log_who") return { ok: true };
  if (action === "summarize_room") {
    const rid = safeRid(p.room_id);
    return await summarizeRoom(null, p, { msgs: await lineMsgs(rid), myIds: [LINE_SELF_ID] });
  }
  if (action === "get_me") {
    const cfg = await getAiConfig();
    return {
      me_id: LINE_SELF_ID,
      owner_ids: await getOwnerIds(),
      internal_room_ids: String(cfg.internalRoomIds || "").split(/[,、\s]+/).filter(x => /^\d+$/.test(x)),
      quick_links: String(cfg.quickLinks || "")
    };
  }
  // 撮影オプションの一覧はChatworkのルームから作るので、ラクロジスタッフのアカウントで取得
  if (action === "get_option_sellers") return await getOptionSellers(getChatworkToken("staff"), p.label);
  if (action === "set_option_override") return await setOptionOverride(p);
  throw new Error("LINEでは使えない操作です: " + action);
}

// 返送タスクアプリ（henso.html）用
exports.henso = require("./henso").henso;


// ==============================
// 分割くん（bunkatuedaban.html）：元のパッキングリストをChatworkへ送る
// ラクロジスタッフのアカウントから、決まったグループへ武田さん宛で投稿
// ==============================
const PACKING_LIST_ROOM_ID = "442684516";
const PACKING_LIST_TO_LINE = "[To:7964085]武田さん";
const PACKING_LIST_MAX_BYTES = 5 * 1024 * 1024; // Chatworkの上限 5MB
const PACKING_LIST_EXT = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv"
};

exports.sendPackingListToChatwork = onCall(
  { region: REGION, secrets: [CW_TOKEN_STAFF], memory: "256MiB", timeoutSeconds: 60 },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "ログインが必要です");
    const { fileName, fileBase64, message } = request.data || {};

    if (typeof fileName !== "string" || typeof fileBase64 !== "string") {
      throw new HttpsError("invalid-argument", "ファイルが届いていません");
    }
    const safeName = fileName.replace(/[\\/:*?"<>|]/g, "_").slice(0, 200);
    const ext = (safeName.split(".").pop() || "").toLowerCase();
    if (!PACKING_LIST_EXT[ext]) {
      throw new HttpsError("invalid-argument", "Excel（xlsx/xls）かCSVだけ送れます");
    }
    if (fileBase64.length > 6990512) {
      throw new HttpsError("invalid-argument", "5MBを超えているため送れません");
    }
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(fileBase64)) {
      throw new HttpsError("invalid-argument", "ファイルデータが正しいBase64形式ではありません");
    }
    const buf = Buffer.from(fileBase64, "base64");
    if (buf.length === 0) throw new HttpsError("invalid-argument", "ファイルが空です");
    if (buf.length > PACKING_LIST_MAX_BYTES) {
      throw new HttpsError("invalid-argument", "5MBを超えているため送れません");
    }
    const body = typeof message === "string" ? message.slice(0, 1000) : "";
    const text = body ? `${PACKING_LIST_TO_LINE}\n${body}` : PACKING_LIST_TO_LINE;

    const form = new FormData();
    form.append("file", new Blob([buf], { type: PACKING_LIST_EXT[ext] }), safeName);
    form.append("message", text);

    const res = await fetch(`https://api.chatwork.com/v2/rooms/${PACKING_LIST_ROOM_ID}/files`, {
      method: "POST",
      headers: { "X-ChatWorkToken": CW_TOKEN_STAFF.value() },
      body: form
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error("Chatwork upload failed", res.status, detail);
      throw new HttpsError("internal", `Chatworkへの送信に失敗しました（${res.status}）`);
    }
    const json = await res.json().catch(() => ({}));
    // 日次報告チェックリストの「medishopee出荷報告確認」に自動でレ点（失敗しても送信は成功扱い）
    let checked = false;
    try { checked = (await autoCheckChecklist(todayJst(), BUNKATU_MEDI_CHECK, "bunkatu_medi")).ok; }
    catch (e) { console.error("チェックリストにレ点を付けられませんでした: " + e.message); }
    return { ok: true, fileId: json.file_id || null, checked };
  }
);

// ラザダくん入庫完了通知
const LAZADA_INBOUND_ROOM_ID = "450617165";

exports.notifyLazadaInboundToChatwork = onCall(
  { region: REGION, secrets: [CW_TOKEN_STAFF], memory: "256MiB", timeoutSeconds: 60 },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "ログインが必要です");
    }

    const { name, code, quantity } = request.data || {};
    const itemName = typeof name === "string" ? name.trim().slice(0, 300) : "";
    const itemCode = typeof code === "string" ? code.trim().slice(0, 100) : "";
    const qty = Number(quantity);
    if (!itemName || !Number.isInteger(qty) || qty <= 0) {
      throw new HttpsError("invalid-argument", "商品名と入庫数量を正しく指定してください");
    }

    const token = CW_TOKEN_STAFF.value();
    if (!token) {
      throw new HttpsError("failed-precondition", "ラクロジスタッフのChatworkトークンが登録されていません");
    }

    const body =
      "いつもお世話になっております。\n" +
      "下記の商品の入庫が完了致しました。\n\n" +
      `商品名：${itemName}\n` +
      `商品コード：${itemCode || "なし"}\n` +
      `数量：${qty}点`;

    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await cw(token, "post", `/rooms/${LAZADA_INBOUND_ROOM_ID}/messages`, {
          body,
          self_unread: "0"
        });
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        if (attempt === 0) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    }
    if (lastError) {
      console.error(lastError);
      throw new HttpsError("internal", `Chatworkに送れませんでした：${lastError.message}`);
    }

    return { ok: true };
  }
);


// ==============================
// 日次報告チェックリスト（checklist.html）に自動でレ点を付ける
//   warehouse_reports/{日付} の sections の中から、項目名が条件に合うチェック項目を探してオンにする
//   その日の記録がまだない時は、チェックリストと同じく「直前の記録日の項目構成」を引き継いで作る
// ==============================
const CL_SECTIONS = ["morning", "noon", "afternoon", "peak", "evening", "reflection"];
// 分割くんmedi で送った時にレ点を付ける項目（項目名に両方の言葉が入っているもの）
const BUNKATU_MEDI_CHECK = t => /medishopee/i.test(t) && /出荷報告/.test(t);
// ニッシントーア報告で送った時にレ点を付ける項目
const NISSHINTOA_CHECK = t => /ニッシントーア/.test(t) && /報告/.test(t);
// GmailでAmazonバッグの発注完了メールを受信した時にレ点を付ける項目
const AMAZON_BAG_CHECK = t => /Amazonバッグ/.test(t) && /発注/.test(t) && /確認/.test(t);

function todayJst() { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }

async function autoCheckChecklist(date, match, by) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return { ok: false, reason: "bad_date" };
  const ref = db.collection("warehouse_reports").doc(date);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    let data;
    if (snap.exists) {
      data = snap.data();
    } else {
      const docId = admin.firestore.FieldPath.documentId();
      const prev = await tx.get(db.collection("warehouse_reports").where(docId, "<", date).orderBy(docId, "desc").limit(1));
      if (prev.empty) return { ok: false, reason: "no_template" };
      const src = prev.docs[0].data().sections || {};
      const secs = {};
      CL_SECTIONS.forEach(k => {
        secs[k] = (Array.isArray(src[k]) ? src[k] : []).map(it => {
          const o = Object.assign({}, it);
          if ("value" in o) o.value = "";
          if ("checked" in o) o.checked = false;
          return o;
        });
      });
      data = { date, sections: secs, frozenChecked: false };
    }
    const secs = data.sections || {};
    let hit = false, changed = !snap.exists;
    CL_SECTIONS.forEach(k => (Array.isArray(secs[k]) ? secs[k] : []).forEach(it => {
      if (!it || it.type !== "checkbox" || !match(String(it.title || ""))) return;
      hit = true;
      if (!it.checked) { it.checked = true; changed = true; }
    }));
    if (!hit) return { ok: false, reason: "no_item" };
    if (changed) {
      tx.set(ref, {
        date, sections: secs, frozenChecked: !!data.frozenChecked,
        updatedAt: new Date().toISOString(), updatedBy: "server_" + by
      }, { merge: true });   // merge がないと、トイレ掃除・ごみ出し・朝礼のチェックが消える
    }
    return { ok: true };
  });
}

// ==============================
// ニッシントーア様への出荷件数の報告（checklist.html の「💬 ニッシントーア報告」タブから）
//   ラクロジスタッフのアカウントで、ニッシントーア様のルームに投稿する
//   送った記録は settings/nisshintoa_report の sent.{日付} に残す（チェックリストの画面に「送信済み」と出る）
//   送れたら、チェックリストの「ニッシントーアチャット報告確認」に自動でレ点
//   件数を出荷件数タブに入れるのは、画面側で行う
// ==============================
const NISSHINTOA_ROOM_ID = "411360327";
const NISSHINTOA_MAX_SENDS_PER_DAY = 3;   // 連打・いたずらよけ

// 本文の {返信先} は、ニッシントーア様からの「その日の出荷依頼」のメッセージへの「返信」に置き換える
//   探す条件：自社以外の人の発言で、送った日が報告する日と同じで、本文に NISSHINTOA_REQUEST_WORDS のどれかが入っているもの（いちばん新しいもの）
//   自社かどうかは、コックピットと同じ判定（ラクロジスタッフ・松下のアカウント＋ STAFF_ACCOUNT_IDS）
//   見つからない時は、返信なしで本文だけ送る
const NISSHINTOA_REQUEST_WORDS = ["本日合計", "〆分の登録"];

async function nisshintoaReplyHead(token, date) {
  try {
    const myIds = (await getMyIds()).map(String);
    const msgs = await cw(token, "get", "/rooms/" + NISSHINTOA_ROOM_ID + "/messages?force=1");
    const dayOf = t => new Date((t || 0) * 1000 + 9 * 3600 * 1000).toISOString().slice(0, 10);
    const list = (Array.isArray(msgs) ? msgs : []).filter(m => {
      const id = String((m.account && m.account.account_id) || "");
      if (!id || myIds.indexOf(id) !== -1) return false;
      if (dayOf(m.send_time) !== date) return false;
      const body = String(m.body || "");
      return NISSHINTOA_REQUEST_WORDS.some(w => body.indexOf(w) !== -1);
    });
    const last = list[list.length - 1];
    if (last) {
      const aid = String(last.account.account_id);
      return "[rp aid=" + aid + " to=" + NISSHINTOA_ROOM_ID + "-" + last.message_id + "]" + (last.account.name || "") + "さん";
    }
  } catch (e) {
    console.error("返信先のメッセージを取れませんでした: " + e.message);
  }
  return "";
}

exports.sendNisshintoaReport = onCall(
  { region: REGION, secrets: [CW_TOKEN_STAFF], memory: "256MiB", timeoutSeconds: 60 },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "ログインが必要です");
    const { date, count, normal, fba, body, by } = request.data || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) throw new HttpsError("invalid-argument", "日付が正しくありません");
    const n = Number(count);
    if (!Number.isInteger(n) || n < 0 || n > 100000) throw new HttpsError("invalid-argument", "件数が正しくありません");
    const text = String(body || "").trim();
    if (!text) throw new HttpsError("invalid-argument", "本文が空です");
    if (text.length > 2000) throw new HttpsError("invalid-argument", "本文が長すぎます（2000文字まで）");
    if (text.indexOf(String(n)) === -1) throw new HttpsError("invalid-argument", "本文に件数が入っていません");

    const ref = db.collection("settings").doc("nisshintoa_report");
    const sends = await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const sent = snap.exists && snap.get("sent") && snap.get("sent")[date]
        ? snap.get("sent")[date]
        : null;
      const previousSends = sent ? Number(sent.sends || 0) : 0;
      if (previousSends >= NISSHINTOA_MAX_SENDS_PER_DAY) return -1;
      const nextSends = previousSends + 1;
      tx.set(ref, {
        sent: {
          [date]: {
            ...sent,
            sends: nextSends
          }
        }
      }, { merge: true });
      return nextSends;
    });
    if (sends < 0) {
      throw new HttpsError("resource-exhausted", `この日はもう${NISSHINTOA_MAX_SENDS_PER_DAY}回送っています。直す時はChatworkで直接送ってください`);
    }

    const token = CW_TOKEN_STAFF.value();
    if (!token) throw new HttpsError("failed-precondition", "ラクロジスタッフのChatworkトークンが登録されていません");
    const replyHead = text.indexOf("{返信先}") !== -1 ? await nisshintoaReplyHead(token, date) : "";
    // 返信先が見つからない時は、{返信先} の行ごと消して本文だけ送る
    const finalText = text.replace(/\{返信先\}(\n?)/g, (_, nl) => replyHead ? replyHead + nl : "").trim();
    let posted;
    try {
      posted = await cw(token, "post", "/rooms/" + NISSHINTOA_ROOM_ID + "/messages", { body: finalText, self_unread: "0" });
    } catch (e) {
      console.error(e);
      throw new HttpsError("internal", "Chatworkに送れませんでした：" + e.message);
    }
    try { await markSentFromCockpit(NISSHINTOA_ROOM_ID, finalText); } catch (e) {}   // AI添削ログに入れないための目印

    await ref.set({
      sent: { [date]: { count: n, normal: Number.isInteger(Number(normal)) ? Number(normal) : n, fba: Number.isInteger(Number(fba)) ? Number(fba) : 0, body: finalText, sentAt: nowSec(), sends: sends, by: String(by || "").slice(0, 40), messageId: String((posted && posted.message_id) || "") } }
    }, { merge: true });

    let checked = false;
    try { checked = (await autoCheckChecklist(date, NISSHINTOA_CHECK, "nisshintoa")).ok; }
    catch (e) { console.error("チェックリストにレ点を付けられませんでした: " + e.message); }
    return { ok: true, checked, sends: sends, replied: !!replyHead };
  }
);


// ==============================
// 議事録アプリ（meeting.html）：文字起こし → 議事録（決まった形式）をAIで作る
//   形式は meeting.html の「議事録を取り込む」で読み取れる形（【全体共有事項】【議題】…）
//   1日の回数に上限をつける（連打・いたずらよけ）。記録：settings/minutes_ai.daily.{日付}
// ==============================
const MINUTES_MAX_PER_DAY = 20;
const MINUTES_MAX_CHARS = 60000;   // 文字起こしの長さの上限（30分の会議でおよそ1〜2万文字）

const MINUTES_RULES = `【ルール】
- 下の【形式】を必ず守る（【】の見出し、「：」「｜」の区切りを変えない）
- 「えーと」「あのー」などは省き、内容だけを短く、わかりやすくまとめる
- 話題ごとに【議題】を分ける。雑談や本題と関係ない話は省く
- 発話者・担当は参加者の名前で書く。文字起こしの流れから推測し、わからなければ空欄にする
- 期限は YYYY-MM-DD で書く。「来週金曜」「月末」などは会議の日付から計算する。決まっていなければ「未定」と書く
- タスク（誰かがやること・確認すること）は1件1行。タスクがない議題には「タスク：」の行を書かない
- 全体への連絡・お知らせは【全体共有事項】に書く。なければ「【全体共有事項】」の行だけ書く
- 文字起こしにない内容は書かない

【形式】
【全体共有事項】
- （共有事項）

【議題】（議題タイトル）
発話者：（名前）
概要：（議論の内容・決まったこと）
・（補足の箇条書き）
タスク：（やること）｜担当：（名前）｜期限：YYYY-MM-DD

（議題の数だけ【議題】のまとまりをくり返す）`;

exports.makeMinutes = onCall(
  { region: REGION, secrets: [OPENAI_API_KEY], memory: "256MiB", timeoutSeconds: 300 },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "ログインが必要です");
    const { date, title, attendees, transcript } = request.data || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) throw new HttpsError("invalid-argument", "日付が正しくありません");
    const text = String(transcript || "").trim();
    if (!text) throw new HttpsError("invalid-argument", "文字起こしが空です");
    if (text.length > MINUTES_MAX_CHARS) {
      throw new HttpsError("invalid-argument", `文字起こしが長すぎます（${MINUTES_MAX_CHARS.toLocaleString()}文字まで）`);
    }
    const names = (Array.isArray(attendees) ? attendees : [])
      .map(s => String(s || "").trim().slice(0, 30)).filter(Boolean).slice(0, 30);
    const meetingTitle = String(title || "").trim().slice(0, 100) || "定例";

    // 1日の回数チェック（日本時間の今日で数える）
    const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
    const ref = db.collection("settings").doc("minutes_ai");
    const used = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const n = Number((snap.exists && snap.get("daily") && snap.get("daily")[today]) || 0);
      if (n >= MINUTES_MAX_PER_DAY) return -1;
      tx.set(ref, { daily: { [today]: n + 1 }, updatedAt: nowSec() }, { merge: true });
      return n + 1;
    });
    if (used < 0) {
      throw new HttpsError("resource-exhausted", `今日はもう${MINUTES_MAX_PER_DAY}回作成しています。明日また試すか、「Claude用にコピー」を使ってください`);
    }

    const system = "あなたは物流会社の社内会議の書記です。会議の文字起こしを、指定された形式の議事録に正確にまとめます。形式以外の前置き・説明・コードブロックは書きません。";
    const prompt = `以下の会議の文字起こしを、決まった形式の議事録にしてください。

日付：${date}
定例タイトル：${meetingTitle}
参加者：${names.length ? names.join("、") : "（未入力）"}

${MINUTES_RULES}

【文字起こし】
${text}`;

    try {
      const minutes = await callAI(prompt, { system, timeoutMs: 240000, tries: 2 });
      return { ok: true, minutes, used };
    } catch (e) {
      console.error("議事録の作成エラー:", e);
      throw new HttpsError("internal", e.message || "議事録を作成できませんでした");
    }
  }
);
