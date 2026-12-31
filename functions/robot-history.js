/* =============================================================
   Robot-in の受注反映履歴を読み、ショップごとに通知漏れがないかを判定する部品
   functions/index.js の scheduledRobotHistory / checkRobotHistoryNow から使う
   ・画面のURLや項目名は決め打ちせず、ログイン画面 → メニューの「受注反映履歴」→ 検索フォーム の順にその場で読み取る
   ・読むだけ。Robot-inのデータは変更しない
   ============================================================= */
const RH_COL = { SHOP: 3, ORDER: 5 };   // 受注CSVの列（shipping-format.js の COL と同じ）

/* rh-pure-start（public/checklist.html と同じ内容。片方だけ直さない） */
const rhNorm = v => String(v ?? '').normalize('NFKC').replace(/^No[:：.]?\s*/i, '').replace(/[\s\uFEFF\-_\u2010-\u2015\u2212\u30fc]/g, '').toUpperCase();
// ShopeeのOrderID（例：261130MPCMG96F）。Robot-inを通らない
const rhIsShopee = k => /^\d{6}(?=[0-9A-Z]*[A-Z])[0-9A-Z]{8}$/.test(k);
// 貼り付けた履歴 → Map(受注番号 → {ok, status})。同じ注文が何度も出るときは、1回でも成功していれば成功
function rhParse(text) {
  const out = new Map();
  for (const m of String(text || '').matchAll(/([#A-Za-z0-9][\w#\-]*)\s+(一部失敗|失敗|成功)(?=\s|$)/g)) {
    const k = rhNorm(m[1]);
    if (!/\d/.test(k)) continue;
    if (!out.get(k)?.ok) out.set(k, { ok: m[2] === '成功', status: m[2] });
  }
  return out;
}
// robotinOrders の記録 → Map(受注番号 → ショップ名)。途中までしかないファイルは使わない
function rhShopMap(docs) {
  const files = new Map(), out = new Map();
  docs.forEach(v => { const id = [v.date, v.name, v.savedAt].join('|'); if (!files.has(id)) files.set(id, []); files.get(id).push(v); });
  files.forEach(list => {
    if (list.length !== list[0].parts) return;
    let rows; try { rows = JSON.parse(list.sort((a, b) => a.part - b.part).map(x => x.data).join('')).rows; } catch (_) { return; }
    (rows || []).forEach(r => { const k = rhNorm(r[RH_COL.ORDER]), shop = String(r[RH_COL.SHOP] || '').trim(); if (k && shop && !out.has(k)) out.set(k, shop); });
  });
  return out;
}
// 梱包した注文 × ショップ × 履歴 → ショップごとの結果。pass＝レ点を付けてよい
function rhJudge(packed, shops, hist) {
  const by = new Map(), unknown = [];
  let shopee = 0;
  packed.forEach(k => {
    const shop = shops.get(k), r = hist.get(k);
    if (!shop) { if (r?.ok) return; if (!r && rhIsShopee(k)) shopee++; else unknown.push(k); return; }
    if (!by.has(shop)) by.set(shop, { shop, packed: 0, ok: 0, ng: 0 });
    const o = by.get(shop); o.packed++;
    if (r) r.ok ? o.ok++ : o.ng++;
  });
  const rank = { missing: 0, failed: 1, ok: 2 };
  const rows = [...by.values()].map(o => ({ ...o, state: o.ng ? 'failed' : o.ok ? 'ok' : 'missing' }))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.shop.localeCompare(b.shop, 'ja'));
  return { rows, unknown, shopee, pass: rows.length > 0 && !unknown.length && rows.every(r => r.state === 'ok') };
}
/* rh-pure-end */

/* ---------- HTMLの読み取り ---------- */
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const unent = (s) => String(s || "").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== "#") return ENT[e.toLowerCase()] ?? m;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
const clean = (html) => String(html || "").replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
const textOf = (html) => unent(clean(html).replace(/<[^>]*>/g, "\n")).replace(/[ \t\r\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
function attrsOf(tag) {
    const out = {};
    for (const m of tag.replace(/^<\w+/, "").matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        const k = m[1].toLowerCase();
        if (!(k in out)) out[k] = unent(m[2] ?? m[3] ?? m[4] ?? "");
    }
    return out;
}
// フォームを読む。ブラウザと同じように、送られる項目だけを fields に入れる
function formsOf(html) {
    return [...clean(html).matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)].map((f) => {
        const a = attrsOf(f[0].match(/^<form\b[^>]*>/i)[0]), fields = [];
        for (const m of f[1].matchAll(/<input\b[^>]*>|<select\b[^>]*>[\s\S]*?<\/select>|<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi)) {
            const t = attrsOf(m[0].match(/^<\w+\b[^>]*>/)[0]), tag = m[0].match(/^<(\w+)/)[1].toLowerCase();
            if (!t.name || "disabled" in t) continue;
            const type = tag === "input" ? (t.type || "text").toLowerCase() : tag;
            if (["button", "reset", "file", "image"].includes(type)) continue;
            let value = t.value ?? "";
            if (type === "checkbox" || type === "radio") { if (!("checked" in t)) continue; value = t.value ?? "on"; }
            if (type === "select") {
                const ops = [...m[0].matchAll(/<option\b[^>]*>([^<]*)/gi)].map((o) => ({ a: attrsOf(o[0].match(/^<option\b[^>]*>/i)[0]), t: unent(o[1]).trim() }));
                const o = ops.find((x) => "selected" in x.a) || ops[0];
                if (!o) continue;
                value = o.a.value ?? o.t;
            }
            if (type === "textarea") value = unent(m[0].replace(/^<[^>]*>|<\/textarea>$/gi, ""));
            if (type === "submit" && fields.some((x) => x.type === "submit")) continue;   // 送信ボタンは最初の1つだけ
            fields.push({ name: t.name, type, value });
        }
        return { action: a.action || "", method: (a.method || "get").toLowerCase(), fields };
    });
}
const linksOf = (html) => [...clean(html).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => ({ href: attrsOf(m[0].match(/^<a\b[^>]*>/i)[0]).href || "", text: textOf(m[1]).replace(/\s+/g, "") }))
    .filter((l) => l.href && !/^(javascript:|#|mailto:)/i.test(l.href));

/* ---------- 通信（Cookieを持ち回る。同じサーバー以外には行かない） ---------- */
class RhError extends Error { constructor(msg, auth) { super(msg); this.auth = !!auth; } }

function session(startUrl, fetchImpl) {
    const origin = new URL(startUrl).origin, jar = {};
    return async function go(url, { method = "GET", body, referer } = {}) {
        for (let i = 0; i < 8; i++) {
            const u = new URL(url, startUrl);
            if (u.origin !== origin) throw new RhError("Robot-in以外の画面に移動しようとしたため止めました");
            const headers = { "User-Agent": "LOGEX-checklist/1.0", Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ") };
            if (referer) headers.Referer = referer;
            if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
            const r = await fetchImpl(u.href, { method, body, headers, redirect: "manual", signal: AbortSignal.timeout(60000) });
            (r.headers.getSetCookie ? r.headers.getSetCookie() : []).forEach((c) => {
                const kv = c.split(";")[0], p = kv.indexOf("=");
                if (p > 0) jar[kv.slice(0, p).trim()] = kv.slice(p + 1).trim();
            });
            if (r.status >= 300 && r.status < 400 && r.headers.get("location")) {
                url = new URL(r.headers.get("location"), u).href; referer = u.href;
                if (r.status !== 307 && r.status !== 308) { method = "GET"; body = undefined; }
                continue;
            }
            if (!r.ok) throw new RhError(`Robot-inの画面を開けませんでした（HTTP ${r.status}）`);
            const buf = Buffer.from(await r.arrayBuffer());
            const cs = ((r.headers.get("content-type") || "").match(/charset=["']?([\w-]+)/i) || buf.toString("latin1", 0, 2048).match(/charset=["']?([\w-]+)/i) || [])[1] || "utf-8";
            let html; try { html = new TextDecoder(cs).decode(buf); } catch (_) { html = buf.toString("utf8"); }
            return { url: u.href, html };
        }
        throw new RhError("Robot-inの画面の移動が多すぎるため止めました");
    };
}
function submit(go, page, form) {
    const q = new URLSearchParams(form.fields.map((f) => [f.name, f.value])).toString();
    const url = new URL(form.action || page.url, page.url);
    if (form.method === "post") return go(url.href, { method: "POST", body: q, referer: page.url });
    url.search = q;
    return go(url.href, { referer: page.url });
}

const DATE_RE = /^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/;
// 受注反映履歴の検索フォーム：日付の欄（期間の開始・終了）が2つあるもの
function historyForm(html) {
    for (const f of formsOf(html)) {
        const texts = f.fields.filter((x) => x.type === "text" || x.type === "date");
        const dated = texts.filter((x) => DATE_RE.test(x.value));
        const pair = dated.length >= 2 ? dated.slice(0, 2) : texts.length === 2 ? texts : null;
        if (pair) return { form: f, pair };
    }
    return null;
}
const sameDay = (v, date) => String(v).split(/[/-]/).map(Number).join("-") === date.split("-").map(Number).join("-");

/* 1つのアカウントの、その日の受注反映履歴を読む → Map(受注番号 → {ok,status}) */
async function fetchHistory(acc, date, fetchImpl = fetch) {
    let host = ""; try { const u = new URL(acc.url); if (u.protocol === "https:") host = u.hostname; } catch (_) { /* 下で止める */ }
    if (!/^[\w-]+\.robot-in\.com$/i.test(host)) throw new RhError("ログイン画面のURLが正しくありません（https://ri○○.robot-in.com/paas/admin/ の形）");
    if (!acc.user || !acc.pass) throw new RhError("ログインIDかパスワードが登録されていません");
    const go = session(acc.url, fetchImpl);

    const top = await go(acc.url);
    const lf = formsOf(top.html).find((f) => f.fields.some((x) => x.type === "password"));
    const pw = lf && lf.fields.find((x) => x.type === "password");
    const id = lf && lf.fields.find((x) => x.type === "text" || x.type === "email");
    if (!pw || !id) throw new RhError("ログイン画面の入力欄を読み取れませんでした（画面が変わった可能性があります）");
    id.value = acc.user; pw.value = acc.pass;
    const home = await submit(go, top, lf);
    if (/認証コード/.test(textOf(home.html))) throw new RhError("2段階認証が有効なため、自動ではログインできません", true);
    if (formsOf(home.html).some((f) => f.fields.some((x) => x.type === "password")) || !/ログアウト/.test(textOf(home.html))) throw new RhError("ログインできませんでした（ログインID・パスワードを確認してください）", true);

    const link = linksOf(home.html).find((l) => l.text === "受注反映履歴");
    if (!link) throw new RhError("メニューに「受注反映履歴」が見つかりませんでした");
    let page = await go(new URL(link.href, home.url).href, { referer: home.url });
    const hf = historyForm(page.html);
    if (!hf) throw new RhError("受注反映履歴の検索フォームを読み取れませんでした");
    const sep = hf.pair.some((x) => x.value.includes("-")) || hf.pair[0].type === "date" ? "-" : "/";
    hf.pair.forEach((x) => { x.value = date.replace(/-/g, sep); });
    page = await submit(go, page, hf.form);
    // 別の日の履歴で判定しないように、検索結果の画面の日付を確かめる
    const after = historyForm(page.html);
    if (!after || !after.pair.every((x) => sameDay(x.value, date))) throw new RhError("日付を指定して検索できませんでした（別の日の履歴が出ています）");
    if (!/該当しま/.test(textOf(page.html))) throw new RhError("検索結果を読み取れませんでした");

    const hist = new Map(), seen = new Set([page.url]);
    for (let i = 0; i < 30; i++) {
        rhMerge(hist, rhParse(textOf(page.html)));
        const next = linksOf(page.html).find((l) => /^(次へ?|次のページ|次の\d+件|>|＞|»|›)[>＞»]*$/.test(l.text));
        const url = next && new URL(next.href, page.url).href;
        if (!url || seen.has(url)) break;
        seen.add(url);
        page = await go(url, { referer: page.url });
    }
    return hist;
}
function rhMerge(to, from) { from.forEach((v, k) => { if (!to.get(k)?.ok) to.set(k, v); }); return to; }

function parseAccounts(json) {
    let list; try { list = JSON.parse(json); } catch (_) { throw new RhError("シークレット ROBOTIN_ACCOUNTS の書き方が正しくありません（JSONとして読めません）"); }
    if (!Array.isArray(list) || !list.length) throw new RhError("シークレット ROBOTIN_ACCOUNTS にアカウントがありません");
    return list;
}

module.exports = { rhNorm, rhIsShopee, rhParse, rhShopMap, rhJudge, rhMerge, fetchHistory, parseAccounts, RhError };
