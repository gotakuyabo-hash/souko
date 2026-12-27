// 依頼まとめ管理（irai.html）の「ラザダくん在庫」タブ。共通の部品は irai.js から読み込む
import { collection, doc, getDoc, getDocs, onSnapshot, serverTimestamp, setDoc, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";
import { $, EXPORT_URL, S, SG, closeSheet, db, esc, half, imgTag, openCamera, printPackSheets, render, sgHide, showSheet, toNum, toast, todayYmd } from "./irai.js";

// ========== ラザダくん（配送管理シート shopeesheet.html）の在庫を見る・手動出庫する ==========
// ラザダくんと同じGAS（getData／addManualOut／deleteManualOut）と、同じFirestoreの保存（delivery_cache）を使う。
// ここで出庫するとラザダくんの「手動出庫シート」に記録され、ラザダくん側の画面にも自動で反映される。
const LZ_API = 'https://script.google.com/macros/s/AKfycbzY5useeP498fwPPMOqw4QYXyHfMP59-uXi8aeR_6XpMrIJ67pTFmqPlFFVbxGO3y95bg/exec'; // ラザダくんの API_URL と同じ
const LZ_SELLERS = 'deliverySellers';   // ラザダくんのセラー一覧
const LZ_CACHE = 'delivery_cache';      // ラザダくんの保存場所（セラーごと）
const LZ_PART = 250000;
const LZ_CLIENT = 'irai_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
const LZ_DESTS = ['Shopee', 'Lazada', 'Amazon', 'サンプル', '返品・破損'];
const LZ = { sellers: [], sellersLoaded: false, sellersErr: '', sid: '', D: null, bySeller: new Map(), billLoading: false, billLoaded: false, billErr: '', v: 0, checking: false, writing: false, err: '', q: '', filter: 'have', unsub: null, token: 0 };
let SM_REMARKS = null, SM_OUTS = {}, smUnsubs = [];
const lzStore = (k, v) => { try { if (v === undefined) return localStorage.getItem(k) || ''; localStorage.setItem(k, v); } catch (e) { return ''; } };
const lzCode = s => half(s).replace(/\s/g, '');   // 全角→半角・空白を取る（ラザダくんと同じ）
const lzSeller = () => LZ.sellers.find(x => x.id === LZ.sid) || {};
const lzMD = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? Number(m[2]) + '/' + Number(m[3]) : String(s || ''); };
const lzShelfOf = x => String(x && (x.shelfNumber || x.shelf_number || x.shelf || x.location || x.place) || '').trim();
const lzMonthEnd = ym => { const [y,m] = String(ym || '').split('-').map(Number); return `${y}-${String(m).padStart(2,'0')}-${String(new Date(y,m,0).getDate()).padStart(2,'0')}`; };
const lzAddMonth1 = s => { const [y,m,d] = String(s || '').split('-').map(Number); if (!y || !m || !d) return ''; const last = new Date(y,m+1,0).getDate(); const n = new Date(y,m,Math.min(d,last)); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}-${String(n.getDate()).padStart(2,'0')}`; };

function lzReset() {
  LZ.token++;   // 読み込み中の結果を捨てる（前のセラーの在庫が出ないように）
  if (LZ.unsub) { LZ.unsub(); LZ.unsub = null; }
  smUnsubs.forEach(u => u()); smUnsubs = []; SM_REMARKS = null; SM_OUTS = {};
  LZ.bySeller.clear();
  Object.assign(LZ, { sellers: [], sellersLoaded: false, sellersErr: '', sid: '', D: null, billLoading: false, billLoaded: false, billErr: '', v: 0, checking: false, writing: false, err: '' });
}

async function lzRun(sheetId, fn, ...args) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(LZ_API)) throw new Error('LZ_API（ラザダくんのGASのURL）が設定されていません');
  const idToken = await S.user.getIdToken();
  let res;
  try {
    res = await fetch(LZ_API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ idToken, sheetId, fn, args }) });
  } catch (e) { throw new Error('ラザダくんのGASにつながりません'); }
  let j;
  try { j = await res.json(); } catch (e) { throw new Error('ラザダくんのGASの返事が読めません'); }
  if (!j.ok) throw new Error(j.error || '処理に失敗しました');
  return j.result;
}

// ---- Firestoreの保存（ラザダくんと同じ形） ----
async function lzReadCache(sid) {
  const ref = doc(db, LZ_CACHE, sid);
  const m = await getDoc(ref);
  if (!m.exists()) return null;
  const meta = m.data();
  const ps = await getDocs(collection(ref, 'parts'));
  const parts = ps.docs.map(d => d.data()).filter(p => p.v === meta.v).sort((a, b) => a.i - b.i);
  if (!meta.parts || parts.length !== meta.parts) return null;
  return { v: meta.v, data: JSON.parse(parts.map(p => p.s).join('')) };
}
async function lzSaveCache() {
  const sid = LZ.sid, D = LZ.D, seller = lzSeller();
  if (!sid || !D) return;
  const json = JSON.stringify(D), v = Date.now(), n = Math.max(1, Math.ceil(json.length / LZ_PART));
  try {
    const ref = doc(db, LZ_CACHE, sid);
    const b = writeBatch(db);
    for (let i = 0; i < n; i++) b.set(doc(ref, 'parts', 'p' + i), { i, v, s: json.slice(i * LZ_PART, (i + 1) * LZ_PART) });
    for (let i = n; i < n + 10; i++) b.delete(doc(ref, 'parts', 'p' + i));
    b.set(ref, { v, parts: n, sheetId: seller.sheetId || '', client: LZ_CLIENT, by: S.user.email, at: serverTimestamp() });
    await b.commit();
    LZ.v = v;   // 保存できてから版番号を進める
  } catch (e) { console.warn('ラザダくんの保存に書けませんでした', e); }
}
// ラザダくん側で入庫・出荷・出庫があったら、自動で差し替える
function lzWatch(sid) {
  if (LZ.unsub) { LZ.unsub(); LZ.unsub = null; }
  if (!sid) return;
  LZ.unsub = onSnapshot(doc(db, LZ_CACHE, sid), snap => {
    const m = snap.data();
    if (!m || m.client === LZ_CLIENT || m.v <= LZ.v || sid !== LZ.sid || LZ.writing) return;
    lzReadCache(sid).then(c => {
      if (!c || sid !== LZ.sid || c.v <= LZ.v || LZ.writing) return;
      LZ.v = c.v; LZ.D = c.data; if (LZ.bySeller) LZ.bySeller.set(sid, c.data); render();
    }).catch(e => console.warn(e));
  }, e => console.warn(e));
}

// ---- 読み込み ----
async function lzLoadSellers() {
  LZ.sellersLoaded = true;
  try {
    const snap = await getDocs(collection(db, LZ_SELLERS));
    LZ.sellers = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => x.sheetId)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ja'));
    LZ.sellersErr = '';
    const saved = lzStore('lzSeller');
    const cur = LZ.sellers.find(x => x.id === saved) || LZ.sellers.find(x => /lazada/i.test(x.platform || '')) || LZ.sellers[0];
    if (cur) lzSelect(cur.id); else render();
  } catch (e) {
    if (e.code !== 'permission-denied') LZ.sellersLoaded = false;   // 通信エラーなどは、次の表示でもう一度読む
    LZ.sellersErr = e.code === 'permission-denied' ? 'ラザダくんのセラー一覧（deliverySellers）を読む許可がありません。Firestoreのルールを確認してください。' : 'セラー一覧を読み込めませんでした：' + e.message;
    render();
  }
}
function lzSelect(id) {
  lzStore('lzSeller', id);
  Object.assign(LZ, { sid: id, D: null, v: 0, err: '' });
  lzWatch(id);
  lzLoad();
}
// 1. 保存済みの内容をすぐ表示 → 2. 裏でシートの最新を読む（ラザダくんと同じ流れ）
async function lzLoad() {
  const sid = LZ.sid, seller = lzSeller();
  if (!sid || !seller.sheetId) { render(); return; }
  const tk = ++LZ.token;
  if (!LZ.D) {
    render();
    const c = await lzReadCache(sid).catch(e => { console.warn(e); return null; });
    if (c && tk === LZ.token && !LZ.D) { LZ.v = c.v; LZ.D = c.data; LZ.bySeller.set(sid, c.data); }
  }
  LZ.checking = true; render();
  const startV = LZ.v;
  try {
    const fresh = await lzRun(seller.sheetId, 'getData');
    if (tk !== LZ.token) return;
    // 読んでいる間にラザダくん側で新しく保存されたら、そちらを優先（古い内容で上書きしない）
    if (LZ.v === startV && !LZ.writing) {
      LZ.D = fresh; LZ.bySeller.set(sid, fresh); LZ.err = '';
      if (!startV) lzSaveCache();   // まだ保存がなかったセラーだけ保存しておく
    }
  } catch (e) {
    if (tk !== LZ.token) return;
    LZ.err = (LZ.D ? 'シートの最新を読めませんでした（保存済みの内容を表示しています）：' : '読み込めませんでした：') + e.message;
  } finally {
    if (tk === LZ.token) { LZ.checking = false; render(); }
  }
}

async function lzLoadBillData() {
  if (LZ.billLoading) return;
  if (LZ.billLoaded) return;
  LZ.billLoading = true; LZ.billErr = '';
  try {
    const snap = await getDocs(collection(db, LZ_SELLERS));
    LZ.sellers = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => x.sheetId)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ja'));
    LZ.sellersLoaded = true;
    await Promise.all(LZ.sellers.map(async seller => {
      const cached = await lzReadCache(seller.id).catch(() => null);
      if (cached) {
        LZ.bySeller.set(seller.id, cached.data);
        if (seller.id === LZ.sid) { LZ.D = cached.data; LZ.v = cached.v; }
      }
      try {
        const fresh = await lzRun(seller.sheetId, 'getData');
        if (fresh) {
          LZ.bySeller.set(seller.id, fresh);
          if (seller.id === LZ.sid && !LZ.writing) LZ.D = fresh;   // 記録中は上書きしない
        }
      } catch (e) {
        console.warn('lzLoadBillData:', seller.id, e);
      }
    }));
    LZ.billLoaded = true;
  } catch (e) {
    LZ.billErr = e.code === 'permission-denied' ? 'ラザダ在庫のセラー一覧を読む許可がありません。' : 'ラザダ在庫を読み込めませんでした：' + e.message;
  } finally {
    LZ.billLoading = false;
    render();
  }
}

// ---- 在庫の計算（ラザダくんの「在庫」タブと同じルール） ----
// 商品コードが一致するものを同じ商品として数える（コードがないものだけ商品名の完全一致）
function lzStock(D) {
  const names = new Map();
  [...(D.inbound || []), ...(D.stock || [])].forEach(b => { const c = lzCode(b.code), n = String(b.name || '').trim(); if (c && n) names.set(n, c); });
  const codeOf = (code, name) => lzCode(code) || names.get(String(name || '').trim()) || '';
  const key = (code, name) => { const c = codeOf(code, name); return c ? 'c:' + c : 'n:' + String(name || '').trim(); };
  const map = new Map();
  const get = (code, name, shelf) => {
    const k = key(code, name);
    if (!map.has(k)) map.set(k, { key: k, name: String(name || '').trim(), code: codeOf(code, name), shelf: lzShelfOf(shelf), inQty: 0, pend: 0, out: 0, man: 0, resv: 0, inSheet: false });
    else if (lzShelfOf(shelf) && !map.get(k).shelf) map.get(k).shelf = lzShelfOf(shelf);
    return map.get(k);
  };
  (D.stock || []).forEach(st => { const x = get(st.code, st.name, st); x.inSheet = true; x.name = String(st.name || '').trim(); });
  (D.inbound || []).forEach(b => {
    const x = get(b.code, b.name);
    if (b.inQty !== '' && b.inQty != null) x.inQty += Number(b.inQty) || 0;
    else if (!b.inDate) x.pend += Number(b.planned) || 0;
  });
  (D.orders || []).forEach(o => {
    const x = map.get(key(o.code, o.item)); if (!x) return;
    if (o.shipped) x.out += Number(o.qty) || 0; else x.resv += Number(o.qty) || 0;
  });
  const man = (D.manual || []).map(m => ({ ...m, qty: Number(m.qty) || 0 }));
  man.forEach(m => { get(m.code, m.name).man += m.qty; });
  const rows = [...map.values()].map(x => ({ ...x, stock: x.inQty - x.out - x.man, avail: x.inQty - x.out - x.man - x.resv }));
  return { rows, man, key };
}

function lzFeeRows(D, ym) {
  if (!D) return [];
  const end = lzMonthEnd(ym);
  const names = new Map();
  [...(D.inbound || []), ...(D.stock || [])].forEach(b => { const c = lzCode(b.code), n = String(b.name || '').trim(); if (c && n) names.set(n, c); });
  const codeOf = (code, name) => lzCode(code) || names.get(String(name || '').trim()) || '';
  const key = (code, name) => { const c = codeOf(code, name); return c ? 'c:' + c : 'n:' + String(name || '').trim(); };
  const stockName = new Map((D.stock || []).map(st => [key(st.code, st.name), String(st.name || '').trim()]));
  const lots = new Map();
  (D.inbound || []).filter(b => b.inDate && b.inDate <= end && Number(b.inQty) > 0)
    .sort((a, b) => String(a.inDate).localeCompare(String(b.inDate)) || Number(a.row || 0) - Number(b.row || 0))
    .forEach(b => {
      const k = key(b.code, b.name);
      if (!lots.has(k)) lots.set(k, []);
      lots.get(k).push({ k, code: codeOf(b.code, b.name), name: stockName.get(k) || String(b.name || '').trim(), inDate: b.inDate, left: Number(b.inQty) });
    });
  const take = (k, qty) => {
    const ls = lots.get(k); if (!ls) return;
    let q = Number(qty) || 0;
    for (const l of ls) { if (q <= 0) break; const t = Math.min(l.left, q); l.left -= t; q -= t; }
  };
  (D.orders || []).forEach(o => {
    if (!o.shipped || (o.shipDate && o.shipDate > end)) return;
    take(key(o.code, o.item), o.qty);
  });
  (D.manual || []).forEach(m => { if (m.date && m.date <= end) take(key(m.code, m.name), m.qty); });
  const rows = [];
  lots.forEach(ls => ls.forEach(l => {
    if (l.left <= 0 || lzAddMonth1(l.inDate) > end) return;
    const endDate = new Date(end + 'T00:00:00Z'), inDate = new Date(l.inDate + 'T00:00:00Z');
    const days = Math.round((endDate - inDate) / 86400000);
    rows.push({ ...l, days });
  }));
  return rows.sort((a, b) => a.inDate.localeCompare(b.inDate) || a.name.localeCompare(b.name, 'ja'));
}

function lzWatchSm() {
  if (smUnsubs.length || !S.user) return;
  smUnsubs.push(onSnapshot(doc(db, 'settings', 'teisha_outs'), snap => {
    SM_OUTS = (snap.exists() && snap.data().orders) || {};
    if (LZ.D) render();
  }, e => console.warn('teisha_outs', e)));
  smUnsubs.push(onSnapshot(doc(db, 'settings', 'teisha_remarks'), snap => {
    SM_REMARKS = snap.exists() ? snap.data() : null;
    if (LZ.D) render();
  }, e => console.warn('teisha_remarks', e)));
}

function smQtyIn(t) {
  const s = String(t || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const m = s.match(/[×xX✕*＊]\s*(\d{1,3})(?!\d)/) || s.match(/(\d{1,3})\s*(?:個|点|セット)\s*[。．.、]?\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}
function smOutPlans() {
  if (!LZ.D) return [];
  const items = Array.isArray(SM_REMARKS && SM_REMARKS.items) ? SM_REMARKS.items : [];
  const { rows } = lzStock(LZ.D);
  return items.map(x => {
    const remark = String(x.remark || '');
    const re = /\d{8,14}/g, hits = []; let mm;
    while ((mm = re.exec(remark))) hits.push({ code: lzCode(mm[0]), at: mm.index, end: re.lastIndex });
    const seen = new Set();
    const uniq = hits.filter(h => !seen.has(h.code) && seen.add(h.code));
    const lines = uniq.map((h, i) => {
      const r = rows.find(y => y.code === h.code);
      const after = remark.slice(h.end, uniq[i + 1] ? uniq[i + 1].at : undefined);
      const q = smQtyIn(after) || (uniq.length === 1 ? (Number(x.qty) || 1) : 1);
      return { code: h.code, row: r || null, qty: q };
    });
    const done = !!SM_OUTS[x.orderNo] || (LZ.D.manual || []).some(m => String(m.note || '').includes(String(x.orderNo)));
    return { ...x, lines, done };
  });
}
function renderSmOut() {
  const box = $('lzSmOut');
  if (!box || !LZ.D) { if (box) box.hidden = true; return; }
  const seller = lzSeller();
  const isTeisha = [seller.name, seller.platform, LZ.D.title].some(v => String(v || '').includes('定者'));
  const plans = SM_REMARKS ? smOutPlans() : [];
  const anyHit = plans.some(p => p.lines.some(l => l.row));
  if (!isTeisha && !anyHit) { box.hidden = true; return; }
  box.hidden = false;
  if (!SM_REMARKS) {
    box.innerHTML = '<h3 class="sec-h">ShopeeMateの在庫からの出荷依頼</h3><p class="hint">まだデータがありません。</p>';
    return;
  }
  if (!plans.length) {
    box.innerHTML = '<h3 class="sec-h">ShopeeMateの在庫からの出荷依頼</h3><p class="hint">備考つきの依頼済み注文はありません。</p>';
    return;
  }
  const at = SM_REMARKS.at ? new Date(SM_REMARKS.at).toLocaleString('ja-JP', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) + '時点' : '';
  box.innerHTML = `<h3 class="sec-h">ShopeeMateの在庫からの出荷依頼（${plans.length}件）<span class="hint">${esc(at)}</span></h3>
    <p class="hint">備考に商品コードがある依頼済み注文です。出庫すると手動出庫シートにも記録します。</p>
    <div class="tbl"><table class="bill"><thead><tr><th>注文番号</th><th>備考</th><th>在庫から引く商品</th><th></th></tr></thead><tbody>
    ${plans.map(p => {
      const ok = p.lines.filter(l => l.row);
      const linesHtml = p.lines.length ? p.lines.map(l => {
        const im = (Array.isArray(p.images) ? p.images : []).find(y => y.code === l.code);
        const img = im ? `<img src="${esc(im.url)}" alt="" loading="lazy" style="width:48px;height:48px;object-fit:contain">` : '';
        return l.row ? `<div>${img}${esc(l.row.name)} <b>×${l.qty}</b> <span class="hint">（棚 ${esc(l.row.shelf || '未設定')}・在庫 ${l.row.stock}）</span></div>`
          : `<div style="color:var(--late)">${esc(l.code)}：在庫に見つかりません</div>`;
      }).join('') : '<span class="hint">商品コードがありません</span>';
      const btn = p.done ? '<span class="badge free">✓ 出庫済み</span>' : (ok.length ? `<button class="btn primary" data-sm-out="${esc(p.orderNo)}">出庫する</button>` : '');
      return `<tr><td class="num">${esc(p.orderNo)}</td><td style="white-space:normal">${esc(p.remark)}</td><td style="white-space:normal">${linesHtml}</td><td>${btn}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}
async function smOutDo(orderNo) {
  if (!LZ.D || !LZ.D.hasManualApi) { toast('GASが手動出庫に対応していません', true); return; }
  const p = smOutPlans().find(x => x.orderNo === orderNo);
  if (!p || p.done) { toast(p ? 'この注文はもう出庫済みです' : '出荷依頼が見つかりません', true); return; }
  const ok = p.lines.filter(l => l.row), ng = p.lines.filter(l => !l.row);
  const msg = `注文 ${orderNo} の分を、在庫から出庫します。\n\n` + ok.map(l => `・${l.row.name} ×${l.qty}（棚 ${l.row.shelf || '未設定'}・在庫 ${l.row.stock}）`).join('\n') +
    (ng.length ? '\n\n※在庫に見つからないコードは出庫しません：' + ng.map(l => l.code).join('、') : '') +
    (ok.some(l => l.qty > l.row.stock) ? '\n\n⚠ 在庫より多く出庫する商品があります' : '');
  if (!confirm(msg + '\n\nよろしいですか？')) return;
  const seller = lzSeller(), sid = LZ.sid;
  LZ.writing = true;
  try {
    const doneLines = [];
    for (const l of ok) {
      const rec = { code: l.row.code, name: l.row.name, qty: l.qty, date: todayYmd(), dest: 'Shopee', staff: lzStore('lastStaff'), note: 'ShopeeMate ' + orderNo };
      let res;
      try { res = await lzRun(seller.sheetId, 'addManualOut', rec); }
      catch (e) {
        // 途中で失敗したら、どこまで記録できたかを知らせる（残りは出庫済み扱いになるため）
        throw new Error((doneLines.length ? `${doneLines.join('、')} は出庫済み。` : '') + `${l.row.name} で失敗：${e.message}（残りはラザダくんの手動出庫で入れてください）`);
      }
      doneLines.push(l.row.name);
      if (sid === LZ.sid) {
        if (res && res.data) { LZ.D = res.data; LZ.bySeller.set(sid, res.data); await lzSaveCache(); }
        else { LZ.D.manual = (LZ.D.manual || []).concat([{ row: -Date.now(), id: '', ...rec }]); LZ.bySeller.set(sid, LZ.D); }
      }
    }
    await setDoc(doc(db, 'settings', 'teisha_outs'), { orders: { [orderNo]: { at: new Date().toISOString(), by: S.user.email, via: 'irai' } } }, { merge: true });
    if (ok.length) {
      printPackSheets([{
        orderId: orderNo,
        src: 'lz',
        sub: [seller.name || LZ.D.title, 'ShopeeMate', todayYmd()].filter(Boolean).join(' '),
        items: ok.map(l => ({ code: l.row.code || '', name: l.row.name, qty: l.qty, shelf: l.row.shelf || '', unknown: !l.row.code }))
      }], 'ラザダ在庫（ShopeeMate出庫）');
    }
    toast(`注文 ${orderNo} の ${ok.length}品目を出庫しました`);
    render();
  } catch (e) {
    toast('出庫できませんでした：' + e.message, true);
  } finally {
    LZ.writing = false;
    render();
  }
}

// ---- 画面 ----
function renderLz() {
  if (!S.user) return;
  lzWatchSm();
  if (!LZ.sellersLoaded) lzLoadSellers();
  const sel = $('lzSeller');
  const sig = LZ.sellers.map(x => x.id + x.name + x.platform).join('|');
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = LZ.sellers.map(x => `<option value="${esc(x.id)}">${esc(x.name)}${x.platform ? '（' + esc(x.platform) + '）' : ''}</option>`).join('');
    sel.dataset.sig = sig;
  }
  sel.hidden = !LZ.sellers.length;
  if (LZ.sellersLoaded && !LZ.sid && LZ.sellers.length) lzSelect(LZ.sellers[0].id);
  if (LZ.sid) sel.value = LZ.sid;

  const D = LZ.D;
  $('lzMeta').textContent = D ? `${D.title || ''}　${D.loadedAt ? D.loadedAt + ' のシート' : ''}${LZ.writing ? '・シートに記録中…' : LZ.checking ? '・最新を確認中…' : ''}` : '';
  const al = [];
  if (LZ.sellersErr) al.push(LZ.sellersErr);
  if (LZ.err) al.push(LZ.err);
  if (LZ.sellersLoaded && !LZ.sellersErr && !LZ.sellers.length && !LZ.sid) al.push('ラザダくんにセラーが登録されていません。ラザダくんの「セラー管理」から追加してください。');
  $('lzAlerts').innerHTML = al.map(t => `<div class="alert">${esc(t)}</div>`).join('');

  if (!D) {
    $('lzList').innerHTML = LZ.sid || !LZ.sellersLoaded ? '<div class="loading">読み込み中…</div>' : '';
    $('lzHist').innerHTML = ''; $('lzHistCount').textContent = '';
    if ($('lzSmOut')) $('lzSmOut').hidden = true;
    return;
  }
  renderSmOut();
  const { rows, man, key } = lzStock(D);
  const q = LZ.q.trim().toLowerCase(), qc = lzCode(q).toLowerCase();
  const hit = r => !q || r.name.toLowerCase().includes(q) || (qc && r.code.toLowerCase().includes(qc));
  const list = rows.filter(r => hit(r) && (LZ.filter === 'all' || r.stock !== 0 || r.resv || r.pend))
    .sort((a, b) => (a.avail < 0 ? 0 : 1) - (b.avail < 0 ? 0 : 1) || (a.code || '~').localeCompare(b.code || '~') || a.name.localeCompare(b.name, 'ja'));
  const total = list.reduce((s, r) => s + r.stock, 0);
  const missing = D.hasStock ? rows.filter(r => !r.inSheet && r.name) : [];   // 在庫シートにない商品（絞り込みに関係なく出す）
  const missingHtml = missing.length ? `<div class="lz-box"><div class="lz-h"><b>在庫シート未登録の商品</b><span class="sum">${missing.length}件</span></div>
    ${missing.map(r => `<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-top:1px solid #e5e7eb"><span style="flex:1;min-width:0">${esc(r.name)}<small style="display:block">${r.code ? esc(r.code) + '　' : ''}入庫 ${r.inQty}・在庫 ${r.stock}</small></span>
      <button type="button" class="mini" data-lzadd="${esc(r.key)}" style="flex:none"${LZ.writing ? ' disabled' : ''}>在庫シートに登録</button></div>`).join('')}</div>` : '';
  $('lzList').innerHTML = missingHtml + (list.length ? `<div class="lz-box"><div class="lz-h"><b>${esc(lzSeller().name || D.title || '')}</b><span class="sum">${list.length}品目・在庫 ${total}点</span></div>
    ${list.map(r => `<button class="lz-row ${r.avail < 0 ? 'neg' : ''} ${r.stock <= 0 && !r.resv ? 'zero' : ''}" data-lzkey="${esc(r.key)}">
      <span class="pimg-wrap">${imgTag(r.code)}<span class="p">${esc(r.name || '（商品名なし）')}</span>${r.inSheet ? '' : '<span class="badge exp">在庫シート未登録</span>'}
        <span class="d" style="display:block">${r.code ? esc(r.code) + '　' : ''}入庫 ${r.inQty}・出荷 ${r.out}${r.man ? '・手動出庫 ' + r.man : ''}${r.resv ? `・未出荷の注文 ${r.resv}・<span class="av">引当後 ${r.avail}</span>` : ''}${r.pend ? '・入荷待ち ' + r.pend : ''}</span></span>
      <span class="q">${r.stock}<small>在庫・タップで出庫</small></span></button>`).join('')}</div>`
    : `<div class="empty">${q ? '当てはまる商品はありません。' : LZ.filter === 'have' ? '在庫のある商品はありません。「すべて」で0点の商品も見られます。' : '商品がありません。'}</div>`);
  $('lzList').querySelectorAll('[data-lzadd]').forEach(b => b.onclick = e => { e.stopPropagation(); lzAddStock(b.dataset.lzadd); });

  // 手動出庫の履歴（新しい順・最大50件）
  const nameOf = new Map(rows.map(r => [r.key, r.name]));
  const hl = man.filter(m => !q || [m.name, m.code, m.dest, m.note, m.staff].join(' ').toLowerCase().includes(q))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (Number(b.row) - Number(a.row)));
  $('lzHistCount').textContent = hl.length ? `${hl.length}件・合計 ${hl.reduce((s, m) => s + m.qty, 0)}点` : '';
  $('lzHist').innerHTML = hl.length ? `<div class="tbl"><table class="bill"><thead><tr><th>出庫日</th><th>商品</th><th class="n">数量</th><th>出庫先</th><th>担当</th><th>備考</th><th></th></tr></thead><tbody>
    ${hl.slice(0, 50).map(m => `<tr><td>${esc(lzMD(m.date))}</td><td style="white-space:normal">${esc(nameOf.get(key(m.code, m.name)) || m.name)}${m.code ? `<div class="hint" style="margin:0">${esc(m.code)}</div>` : ''}</td>
      <td class="n"><b>${m.qty}</b></td><td>${esc(m.dest)}</td><td>${esc(m.staff)}</td><td style="white-space:normal">${esc(m.note)}</td>
      <td><button class="mini danger" data-lzdel="${esc(m.row)}">取り消し</button></td></tr>`).join('')}</tbody></table></div>${hl.length > 50 ? '<p class="hint">古い履歴はラザダくんで確認できます。</p>' : ''}`
    : `<p class="hint">${q ? '当てはまる手動出庫はありません。' : 'まだ手動出庫はありません。'}</p>`;
}

// ---- 在庫シートにない商品を、1件ずつ在庫シートに登録する（ラザダくんの「在庫シートに未登録の商品を追加」と同じGASの処理） ----
async function lzAddStock(key) {
  const D = LZ.D;
  if (!D) return;
  if (LZ.writing) { toast('シートに記録中です。少し待ってからもう一度押してください'); return; }
  const r = lzStock(D).rows.find(x => x.key === key);
  if (!r) return;
  if (r.inSheet) { toast('この商品はもう在庫シートに登録されています'); return; }
  const sid = LZ.sid, seller = lzSeller();
  if (!confirm(`${seller.name || D.title || ''} の在庫シートに登録します。\n\n商品名：${r.name}\n商品コード：${r.code || 'なし'}\n\nこのセラーの商品で間違いありませんか？`)) return;
  LZ.writing = true; render();
  try {
    const res = await lzRun(seller.sheetId, 'addStockItems', [{ name: r.name, code: r.code }]);
    if (sid === LZ.sid) {
      if (res && res.data) { LZ.D = res.data; LZ.bySeller.set(sid, res.data); await lzSaveCache(); }   // ラザダくんの画面にも反映
      else setTimeout(lzLoad, 0);
    }
    if (res && res.errors && res.errors.length) toast('登録できませんでした：' + res.errors.join(' / '));
    else if (res && res.added === 0) toast('追加されませんでした。在庫シートにもう登録されていないか確認してください');
    else toast(`${r.name} を在庫シートに登録しました`);
  } catch (e) { toast('登録できませんでした：' + e.message); }
  finally { LZ.writing = false; render(); }
}

// ---- 手動出庫 ----
function openLzOut(presetKey, opt = {}) {
  const D = LZ.D;
  if (!D) { toast('在庫を読み込み中です。少し待ってください'); return; }
  if (!D.hasManualApi) { toast('ラザダくんのGASが手動出庫に対応していません。新しいGASのコードで「新バージョン」としてデプロイしてください'); return; }
  const { rows } = lzStock(D);
  const list = rows.slice().sort((a, b) => (a.code || '~').localeCompare(b.code || '~') || a.name.localeCompare(b.name, 'ja'));
  if (!list.length) { toast('商品がありません。先にラザダくんで入庫を登録してください'); return; }
  const dests = [...new Set([...LZ_DESTS, ...(D.manual || []).map(m => m.dest)].filter(Boolean))];
  const sid = LZ.sid, seller = lzSeller();
  const sh = $('sheet');
  sh.dataset.id = 'lz'; sh.dataset.kind = 'lz'; sh.dataset.dirty = '1'; sh.dataset.f = 'lz';
  sh.innerHTML = `
    <div class="sheet-h"><div><h2>ラザダくん 手動出庫</h2><div class="sub">${esc(seller.name || D.title || '')}${seller.platform ? '（' + esc(seller.platform) + '）' : ''}　注文シートにない出庫を在庫から引きます</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button></div>
    <div class="lotform">
      <label class="field"><span>商品を探す（商品名・コード・バーコード）</span><div class="hk-code"><input id="lzoC" autocomplete="off" placeholder="入力すると候補が出ます"><button class="mini" id="lzoCam" aria-label="カメラでJANを読む">📷</button></div></label>
      <label class="field"><span>商品</span><select id="lzoI"><option value="">選んでください</option>
        ${list.map(r => `<option value="${esc(r.key)}" ${r.key === presetKey ? 'selected' : ''}>${esc((r.code ? r.code + '　' : '') + r.name)}（在庫 ${r.stock}）</option>`).join('')}</select></label>
      <p class="hint" id="lzoHint"></p>
      <div class="two">
        <label class="field"><span>出庫数</span><input id="lzoQ" class="num-in" inputmode="numeric" value="${esc(opt.defaultQty != null ? opt.defaultQty : '')}"></label>
        <label class="field"><span>出庫日</span><input type="date" id="lzoD" value="${todayYmd()}"></label>
      </div>
      <div class="two">
        <label class="field"><span>出庫先・用途</span><input id="lzoDest" list="lzoDests" autocomplete="off" value="${esc(lzStore('lastManDest') || 'Shopee')}"></label>
        <label class="field"><span>担当者</span><input id="lzoS" autocomplete="off" value="${esc(lzStore('lastStaff'))}"></label>
      </div>
      <datalist id="lzoDests">${dests.map(d => `<option value="${esc(d)}">`).join('')}</datalist>
      <label class="field"><span>備考（任意・Order IDなど）</span><input id="lzoN" autocomplete="off" value="${esc(opt.defaultNote || '')}"></label>
      <label class="oid-toggle"><input type="checkbox" id="lzoPrint" checked> 出庫時に検品書を印刷する</label>
      <div class="actions"><button class="primary" id="lzoGo" style="background:var(--lz)">出庫する</button></div>
    </div>`;
  $('closeSheet').onclick = closeSheet;
  const pick = () => list.find(x => x.key === $('lzoI').value);
  const hint = () => {
    const r = pick(), h = $('lzoHint');
    h.style.color = '';
    h.textContent = r ? `在庫 ${r.stock}点・未出荷の注文 ${r.resv || 0}点・引当後 ${r.avail}点` : '';
  };
  const byCode = () => {
    const raw = $('lzoC').value, c = lzCode(raw), digits = /^[0-9０-９\s]+$/.test(raw);
    if (digits && raw !== c) $('lzoC').value = c;   // 商品名を日本語で入力している途中は書き換えない
    if (!c) return false;
    const r = list.find(x => x.code === c);
    if (r) { $('lzoI').value = r.key; hint(); return true; }
    $('lzoI').value = ''; hint();   // 前に選んだ商品のまま出庫しないように、選び直してもらう
    if (!digits) return false;
    $('lzoHint').textContent = 'このコードの商品が見つかりません'; $('lzoHint').style.color = '#B35C00';
    return false;
  };
  $('lzoC').oninput = byCode;
  $('lzoCam').onclick = () => openCamera(code => { $('lzoC').value = code; (byCode() ? $('lzoQ') : $('lzoI')).focus(); });
  $('lzoC').onkeydown = e => {   // バーコードリーダーのEnterでは登録せず、出庫数へ進む
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    if (byCode()) $('lzoQ').focus();
    else if (/^[0-9０-９\s]*$/.test($('lzoC').value)) $('lzoI').focus();
    else toast('候補から商品を選んでください');
  };
  SG.set('lzoC', {
    list: (el, text) => list.filter(r => text || r.stock > 0).sort((a, b) => (b.stock > 0) - (a.stock > 0))
      .map(r => ({ name: r.name, code: r.code, qty: r.stock, data: r,
        sub: [r.code, r.shelf && '棚 ' + r.shelf, r.resv && `未出荷の注文 ${r.resv}`].filter(Boolean).join('・') })),
    hideExact: true,
    pick: r => { $('lzoC').value = r.code || r.name; $('lzoI').value = r.key; hint(); $('lzoQ').focus(); }
  });
  $('lzoI').onchange = hint;
  hint();
  $('lzoGo').onclick = async () => {
    const r = pick(), qty = toNum($('lzoQ').value), date = $('lzoD').value;
    if (!r) { toast('商品を選んでください'); return; }
    if (!Number.isInteger(qty) || qty <= 0) { toast('出庫数を1以上の整数で入れてください'); return; }
    if (!date) { toast('出庫日を入れてください'); return; }
    if (qty > r.stock && !confirm(`在庫（${r.stock}点）より多く出庫します。よろしいですか？`)) return;
    if (sid !== LZ.sid) { toast('セラーが切り替わりました。もう一度開いてください'); closeSheet(); return; }
    const staff = $('lzoS').value.trim(), dest = $('lzoDest').value.trim();
    const shouldPrint = $('lzoPrint') ? $('lzoPrint').checked : true;
    if (staff) lzStore('lastStaff', staff);
    if (dest) lzStore('lastManDest', dest);
    const rec = { code: r.code, name: r.name, qty, date, dest, staff, note: $('lzoN').value.trim() };
    const b = $('lzoGo'); b.disabled = true; b.textContent = 'シートに記録中…';
    LZ.writing = true; render();
    try {
      const res = await lzRun(seller.sheetId, 'addManualOut', rec);
      let msg = `${r.name} を ${qty}点 出庫しました`;
      const sk = (res && res.fix && res.fix.skipped) || [];
      if (sk.length) msg += `（在庫シートの出庫数が手入力の商品：${sk.slice(0, 3).join('、')}${sk.length > 3 ? ' ほか' : ''}）`;
      if (sid === LZ.sid) {
        if (res && res.data) { LZ.D = res.data; LZ.bySeller.set(sid, res.data); await lzSaveCache(); }   // ラザダくんの画面にも反映
        else { LZ.D.manual = (LZ.D.manual || []).concat([{ row: -Date.now(), id: '', ...rec }]); LZ.bySeller.set(sid, LZ.D); setTimeout(lzLoad, 0); }
      }
      closeSheet(); toast(msg);
      if (shouldPrint) {
        printPackSheets([{
          orderId: opt.orderId || rec.note || [seller.name || D.title, date].filter(Boolean).join(' '),
          src: 'lz',
          sub: [seller.name || D.title, dest, date, staff].filter(Boolean).join(' '),
          items: [{ code: r.code || '', name: r.name, qty, shelf: r.shelf || '', unknown: !r.code }]
        }], 'ラザダ在庫（手動出庫）');
      }
      if (typeof opt.onDone === 'function') {
        try { await opt.onDone(); toast('依頼を完了にしました'); } catch (e) { toast('在庫登録は完了しましたが、依頼の完了更新に失敗しました：' + e.message); }
      }
    } catch (e) {
      b.disabled = false; b.textContent = '出庫する';
      toast('出庫できませんでした：' + e.message);
    } finally { LZ.writing = false; render(); }
  };
  showSheet();
  setTimeout(() => (presetKey ? $('lzoQ') : $('lzoC')).focus(), 250);
}

// ---- 入庫の登録（ラザダくんの「入庫」タブと同じ。📷でJANを読み、はじめての商品はネットで商品名を探す） ----
function openLzIn(opt = {}) {
  const D = LZ.D;
  if (!D) { toast('在庫を読み込み中です。少し待ってください'); return; }
  if (D.hasInbound === false) { toast('ラザダくんのシートに「入庫シート」が見つかりません'); return; }
  const sid = LZ.sid, seller = lzSeller();
  const names = new Map();   // コード → 商品名（在庫シート＞入庫シートの順）
  [...(D.inbound || []), ...(D.stock || [])].forEach(b => { const c = lzCode(b.code), n = String(b.name || '').trim(); if (c && n) names.set(c, n); });
  const sh = $('sheet');
  sh.dataset.id = 'lzin'; sh.dataset.kind = 'lzin'; sh.dataset.dirty = '1'; sh.dataset.f = 'lz';
  sh.innerHTML = `
    <div class="sheet-h"><div><h2>ラザダくん 入庫を登録</h2><div class="sub">${esc(seller.name || D.title || '')}${seller.platform ? '（' + esc(seller.platform) + '）' : ''}</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button></div>
    <div class="lotform">
      <label class="field"><span>商品コード（JAN・バーコード可）</span>
        <div class="hk-code"><input id="lziC" autocomplete="off" inputmode="numeric" placeholder="読むか入力"><button class="mini" id="lziCam" aria-label="カメラでJANを読む">📷</button><button class="mini" id="lziFind">🔍 検索</button></div></label>
      <p class="hint" id="lziHint"></p>
      <div class="hk-hits" id="lziHits"></div>
      <label class="field"><span>商品名</span><input id="lziN" autocomplete="off" placeholder="入力すると登録済みの商品が候補に出ます"></label>
      <label class="field"><span>賞味期限（任意）</span><input id="lziE" autocomplete="off" placeholder="2026/06"></label>
      <div class="two">
        <label class="field"><span>入荷予定数</span><input id="lziP" class="num-in" inputmode="numeric"></label>
        <label class="field"><span>入庫数量</span><input id="lziQ" class="num-in" inputmode="numeric"></label>
      </div>
      <div class="two">
        <label class="field"><span>入荷日</span><input type="date" id="lziD" value="${todayYmd()}"></label>
        <label class="field"><span>担当者</span><input id="lziS" autocomplete="off" value="${esc(lzStore('lastStaff'))}"></label>
      </div>
      <label class="field"><span>備考（任意）</span><input id="lziNote" autocomplete="off" value="${esc(opt.defaultNote || '')}"></label>
      <p class="hint">入荷日を空にすると「入荷待ち」として登録します（そのときは入荷予定数を入れてください）。</p>
      <div class="actions"><button class="primary" id="lziGo" style="background:var(--lz)">入庫を登録</button></div>
    </div>`;
  $('closeSheet').onclick = closeSheet;
  const hint = (t, ok) => { $('lziHint').textContent = t || ''; $('lziHint').style.color = ok ? 'var(--ok)' : (t ? '#B35C00' : ''); };
  const known = () => {
    const c = lzCode($('lziC').value);
    if ($('lziC').value !== c) $('lziC').value = c;
    if (!c) { hint(''); return false; }
    const n = names.get(c);
    if (n) { $('lziN').value = n; hint('登録済みの商品です：' + n, true); return true; }
    hint('はじめてのコードです。🔍で商品名を探すか、手で入れてください');
    return false;
  };
  const inSuggest = {
    list: () => lzStock(D).rows.filter(r => r.name).map(r => ({ name: r.name, code: r.code, qty: r.stock, data: r, sub: [r.code, r.shelf && '棚 ' + r.shelf].filter(Boolean).join('・') })),
    head: '登録済みの商品', hideExact: true, quiet: true,
    pick: r => {
      if (r.code) $('lziC').value = r.code;
      $('lziN').value = r.name; $('lziHits').innerHTML = '';
      hint('登録済みの商品です：' + r.name, true);
      $('lziQ').focus();
    }
  };
  SG.set('lziN', inSuggest);
  SG.set('lziC', { ...inSuggest, needText: true });
  const find = async () => {
    sgHide();
    const code = lzCode($('lziC').value), box = $('lziHits'), btn = $('lziFind');
    if (!code) { toast('先に商品コードを入れてください'); $('lziC').focus(); return; }
    btn.disabled = true; btn.textContent = '検索中…';
    try {
      const idToken = await S.user.getIdToken();
      const res = await fetch(EXPORT_URL, { method: 'POST', body: JSON.stringify({ idToken, action: 'lookup', code }) });
      const r = await res.json();
      if (!r.ok) { box.innerHTML = ''; toast(r.message || '検索できませんでした'); return; }
      if (!(r.items || []).length) { box.innerHTML = '<p class="hint">見つかりませんでした。商品名を手で入れてください。</p>'; return; }
      box.innerHTML = r.items.map((h, i) => `<button class="hk-hit" data-i="${i}">${h.image ? `<img src="${esc(h.image)}" alt="" loading="lazy">` : ''}
          <span>${esc(h.clean || h.name)}<small>${esc([h.brand, h.jan && 'JAN ' + h.jan].filter(Boolean).join('・'))}</small></span></button>`).join('')
        + '<div class="credit"><a href="https://developer.yahoo.co.jp/sitemap/" target="_blank" rel="noopener">Web Services by Yahoo! JAPAN</a></div>';
      box.querySelectorAll('.hk-hit').forEach(b => b.onclick = () => {
        const h = r.items[+b.dataset.i];
        $('lziN').value = h.clean || h.name; box.innerHTML = '';
        hint('ネットの商品名を入れました（必要なら直してください）', true);
        $('lziQ').focus();
      });
    } catch (e) { toast('検索できませんでした。少し待ってから、もう一度お試しください'); }
    finally { btn.disabled = false; btn.textContent = '🔍 検索'; }
  };
  $('lziC').oninput = () => { $('lziHits').innerHTML = ''; known(); };
  $('lziC').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (known()) $('lziQ').focus(); else find(); } };
  $('lziFind').onclick = find;
  $('lziCam').onclick = () => openCamera(code => { $('lziC').value = code; $('lziHits').innerHTML = ''; if (known()) $('lziQ').focus(); else find(); });
  $('lziGo').onclick = async () => {
    const entry = { name: $('lziN').value.trim(), code: lzCode($('lziC').value), planned: half($('lziP').value).trim(), expiry: $('lziE').value.trim(),
      inDate: $('lziD').value, inQty: half($('lziQ').value).trim(), staff: $('lziS').value.trim(), note: $('lziNote').value.trim() };
    if (!entry.name) { toast('商品名を入れてください'); return; }
    if (entry.inQty !== '' && !/^\d+$/.test(entry.inQty)) { toast('入庫数量は数字で入れてください'); return; }
    if (entry.planned !== '' && !/^\d+$/.test(entry.planned)) { toast('入荷予定数は数字で入れてください'); return; }
    if (entry.inDate && entry.inQty === '') { toast('入荷日を入れたときは入庫数量も入れてください'); return; }
    if (!entry.inDate && entry.planned === '') { toast('入荷待ちで登録するときは入荷予定数を入れてください'); return; }
    if (sid !== LZ.sid) { toast('セラーが切り替わりました。もう一度開いてください'); closeSheet(); return; }
    if (entry.staff) lzStore('lastStaff', entry.staff);
    const b = $('lziGo'); b.disabled = true; b.textContent = 'シートに記録中…';
    LZ.writing = true; render();
    try {
      const res = await lzRun(seller.sheetId, 'addInbound', entry);
      if (sid === LZ.sid) {
        if (res && res.data) { LZ.D = res.data; LZ.bySeller.set(sid, res.data); await lzSaveCache(); }   // ラザダくんの画面にも反映
        else { LZ.D.inbound = (LZ.D.inbound || []).concat([{ row: -Date.now(), ...entry }]); LZ.bySeller.set(sid, LZ.D); setTimeout(lzLoad, 0); }
      }
      closeSheet();
      toast(entry.inDate ? `${entry.name} を ${entry.inQty}点 入庫しました` : `${entry.name} を入荷待ちとして登録しました`);
      if (entry.inDate) {
        const quantity = toNum(entry.inQty);
        if (quantity > 0) {
          let notified = false;
          let notifyError = null;
          for (let attempt = 0; attempt < 2 && !notified; attempt++) {
            try {
              const notify = httpsCallable(
                getFunctions(getApp(), "asia-northeast1"),
                "notifyLazadaInboundToChatwork",
                { timeout: 60000 }
              );
              await notify({ name: entry.name, code: entry.code, quantity });
              notified = true;
            } catch (e) {
              notifyError = e;
              if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 1000));
            }
          }
          if (!notified) {
            toast(`入庫登録は完了しましたが、Chatwork通知に失敗しました：${notifyError?.message || '不明なエラー'}`, 8000);
          }
        } else {
          toast('入庫登録は完了しましたが、入庫数量が通知できる形式ではありません', 8000);
        }
      }
      if (typeof opt.onDone === 'function') {
        try { await opt.onDone(); toast('依頼を完了にしました'); } catch (e) { toast('在庫登録は完了しましたが、依頼の完了更新に失敗しました：' + e.message); }
      }
    } catch (e) {
      b.disabled = false; b.textContent = '入庫を登録';
      toast('登録できませんでした：' + e.message);
    } finally { LZ.writing = false; render(); }
  };
  showSheet();
  setTimeout(() => $('lziC').focus(), 250);
}

async function lzDelOut(row) {
  const D = LZ.D; if (!D) return;
  const m = (D.manual || []).find(x => String(x.row) === String(row));
  if (!m) return;
  if (Number(m.row) < 0) { toast('この出庫はまだシートに反映中です。少し待ってからもう一度押してください'); return; }
  if (!confirm(`「${m.name} ×${m.qty}」（${lzMD(m.date)}）の手動出庫を取り消しますか？\n手動出庫シートの行を消して、在庫に戻します。`)) return;
  const sid = LZ.sid, seller = lzSeller();
  LZ.writing = true; render();
  try {
    const res = await lzRun(seller.sheetId, 'deleteManualOut', { row: m.row, id: m.id });
    if (sid === LZ.sid) {
      if (res && res.data) { LZ.D = res.data; LZ.bySeller.set(sid, res.data); await lzSaveCache(); }
      else { LZ.D.manual = (LZ.D.manual || []).filter(x => x.row !== m.row); LZ.bySeller.set(sid, LZ.D); setTimeout(lzLoad, 0); }
    }
    toast('手動出庫を取り消しました');
  } catch (e) { toast('取り消せませんでした：' + e.message); }
  finally { LZ.writing = false; render(); }
}


// ほかのファイル（irai.js・irai-zaico.js）から使う部品
export { LZ, lzCode, lzDelOut, lzFeeRows, lzLoad, lzLoadBillData, lzReset, lzSelect, lzStock, lzStore, openLzIn, openLzOut, renderLz, smOutDo };
