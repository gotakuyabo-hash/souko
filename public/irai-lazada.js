// 依頼まとめ管理（irai.html）の「ラザダくん在庫」タブ。共通の部品は irai.js から読み込む
import { collection, doc, getDoc, getDocs, onSnapshot, serverTimestamp, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { $, EXPORT_URL, S, closeSheet, db, esc, half, imgTag, openCamera, render, showSheet, toNum, toast, todayYmd } from "./irai.js";

// ========== ラザダくん（配送管理シート shopeesheet.html）の在庫を見る・手動出庫する ==========
// ラザダくんと同じGAS（getData／addManualOut／deleteManualOut）と、同じFirestoreの保存（delivery_cache）を使う。
// ここで出庫するとラザダくんの「手動出庫シート」に記録され、ラザダくん側の画面にも自動で反映される。
const LZ_API = 'https://script.google.com/macros/s/AKfycbzY5useeP498fwPPMOqw4QYXyHfMP59-uXi8aeR_6XpMrIJ67pTFmqPlFFVbxGO3y95bg/exec'; // ラザダくんの API_URL と同じ
const LZ_SELLERS = 'deliverySellers';   // ラザダくんのセラー一覧
const LZ_CACHE = 'delivery_cache';      // ラザダくんの保存場所（セラーごと）
const LZ_PART = 250000;
const LZ_CLIENT = 'irai_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
const LZ_DESTS = ['Shopee', 'Lazada', 'Amazon', 'サンプル', '返品・破損'];
const LZ = { sellers: [], sellersLoaded: false, sellersErr: '', sid: '', D: null, v: 0, checking: false, writing: false, err: '', q: '', filter: 'have', unsub: null, token: 0 };
const lzStore = (k, v) => { try { if (v === undefined) return localStorage.getItem(k) || ''; localStorage.setItem(k, v); } catch (e) { return ''; } };
const lzCode = s => half(s).replace(/\s/g, '');   // 全角→半角・空白を取る（ラザダくんと同じ）
const lzSeller = () => LZ.sellers.find(x => x.id === LZ.sid) || {};
const lzMD = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? Number(m[2]) + '/' + Number(m[3]) : String(s || ''); };

function lzReset() {
  if (LZ.unsub) { LZ.unsub(); LZ.unsub = null; }
  Object.assign(LZ, { sellers: [], sellersLoaded: false, sellersErr: '', sid: '', D: null, v: 0, checking: false, writing: false, err: '' });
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
    LZ.v = v;
    await b.commit();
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
      LZ.v = c.v; LZ.D = c.data; render();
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
    if (c && tk === LZ.token && !LZ.D) { LZ.v = c.v; LZ.D = c.data; }
  }
  LZ.checking = true; render();
  const startV = LZ.v;
  try {
    const fresh = await lzRun(seller.sheetId, 'getData');
    if (tk !== LZ.token) return;
    // 読んでいる間にラザダくん側で新しく保存されたら、そちらを優先（古い内容で上書きしない）
    if (LZ.v === startV && !LZ.writing) {
      LZ.D = fresh; LZ.err = '';
      if (!startV) lzSaveCache();   // まだ保存がなかったセラーだけ保存しておく
    }
  } catch (e) {
    if (tk !== LZ.token) return;
    LZ.err = (LZ.D ? 'シートの最新を読めませんでした（保存済みの内容を表示しています）：' : '読み込めませんでした：') + e.message;
  } finally {
    if (tk === LZ.token) { LZ.checking = false; render(); }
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
  const get = (code, name) => {
    const k = key(code, name);
    if (!map.has(k)) map.set(k, { key: k, name: String(name || '').trim(), code: codeOf(code, name), inQty: 0, pend: 0, out: 0, man: 0, resv: 0, inSheet: false });
    return map.get(k);
  };
  (D.stock || []).forEach(st => { const x = get(st.code, st.name); x.inSheet = true; x.name = String(st.name || '').trim(); });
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

// ---- 画面 ----
function renderLz() {
  if (!S.user) return;
  if (!LZ.sellersLoaded) lzLoadSellers();
  const sel = $('lzSeller');
  const sig = LZ.sellers.map(x => x.id + x.name + x.platform).join('|');
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = LZ.sellers.map(x => `<option value="${esc(x.id)}">${esc(x.name)}${x.platform ? '（' + esc(x.platform) + '）' : ''}</option>`).join('');
    sel.dataset.sig = sig;
  }
  sel.hidden = !LZ.sellers.length;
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
    return;
  }
  const { rows, man, key } = lzStock(D);
  const q = LZ.q.trim().toLowerCase(), qc = lzCode(q).toLowerCase();
  const hit = r => !q || r.name.toLowerCase().includes(q) || (qc && r.code.toLowerCase().includes(qc));
  const list = rows.filter(r => hit(r) && (LZ.filter === 'all' || r.stock !== 0 || r.resv || r.pend))
    .sort((a, b) => (a.avail < 0 ? 0 : 1) - (b.avail < 0 ? 0 : 1) || (a.code || '~').localeCompare(b.code || '~') || a.name.localeCompare(b.name, 'ja'));
  const total = list.reduce((s, r) => s + r.stock, 0);
  $('lzList').innerHTML = list.length ? `<div class="lz-box"><div class="lz-h"><b>${esc(lzSeller().name || D.title || '')}</b><span class="sum">${list.length}品目・在庫 ${total}点</span></div>
    ${list.map(r => `<button class="lz-row ${r.avail < 0 ? 'neg' : ''} ${r.stock <= 0 && !r.resv ? 'zero' : ''}" data-lzkey="${esc(r.key)}">
      <span class="pimg-wrap">${imgTag(r.code)}<span class="p">${esc(r.name || '（商品名なし）')}</span>${r.inSheet ? '' : '<span class="badge exp">在庫シート未登録</span>'}
        <span class="d" style="display:block">${r.code ? esc(r.code) + '　' : ''}入庫 ${r.inQty}・出荷 ${r.out}${r.man ? '・手動出庫 ' + r.man : ''}${r.resv ? `・未出荷の注文 ${r.resv}・<span class="av">引当後 ${r.avail}</span>` : ''}${r.pend ? '・入荷待ち ' + r.pend : ''}</span></span>
      <span class="q">${r.stock}<small>在庫・タップで出庫</small></span></button>`).join('')}</div>`
    : `<div class="empty">${q ? '当てはまる商品はありません。' : LZ.filter === 'have' ? '在庫のある商品はありません。「すべて」で0点の商品も見られます。' : '商品がありません。'}</div>`;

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

// ---- 手動出庫 ----
function openLzOut(presetKey) {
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
      <label class="field"><span>商品コード（バーコード可）</span><div class="hk-code"><input id="lzoC" autocomplete="off" placeholder="読むと下の商品が選ばれます"><button class="mini" id="lzoCam" aria-label="カメラでJANを読む">📷</button></div></label>
      <label class="field"><span>商品</span><select id="lzoI"><option value="">選んでください</option>
        ${list.map(r => `<option value="${esc(r.key)}" ${r.key === presetKey ? 'selected' : ''}>${esc((r.code ? r.code + '　' : '') + r.name)}（在庫 ${r.stock}）</option>`).join('')}</select></label>
      <p class="hint" id="lzoHint"></p>
      <div class="two">
        <label class="field"><span>出庫数</span><input id="lzoQ" class="num-in" inputmode="numeric"></label>
        <label class="field"><span>出庫日</span><input type="date" id="lzoD" value="${todayYmd()}"></label>
      </div>
      <div class="two">
        <label class="field"><span>出庫先・用途</span><input id="lzoDest" list="lzoDests" autocomplete="off" value="${esc(lzStore('lastManDest') || 'Shopee')}"></label>
        <label class="field"><span>担当者</span><input id="lzoS" autocomplete="off" value="${esc(lzStore('lastStaff'))}"></label>
      </div>
      <datalist id="lzoDests">${dests.map(d => `<option value="${esc(d)}">`).join('')}</datalist>
      <label class="field"><span>備考（任意・Order IDなど）</span><input id="lzoN" autocomplete="off"></label>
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
    const c = lzCode($('lzoC').value);
    if ($('lzoC').value !== c) $('lzoC').value = c;
    if (!c) return false;
    const r = list.find(x => x.code === c);
    if (r) { $('lzoI').value = r.key; hint(); return true; }
    $('lzoHint').textContent = 'このコードの商品が見つかりません'; $('lzoHint').style.color = '#B35C00';
    return false;
  };
  $('lzoC').oninput = byCode;
  $('lzoCam').onclick = () => openCamera(code => { $('lzoC').value = code; (byCode() ? $('lzoQ') : $('lzoI')).focus(); });
  $('lzoC').onkeydown = e => {   // バーコードリーダーのEnterでは登録せず、出庫数へ進む
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    (byCode() ? $('lzoQ') : $('lzoI')).focus();
  };
  $('lzoI').onchange = hint;
  hint();
  $('lzoGo').onclick = async () => {
    const r = pick(), qty = toNum($('lzoQ').value), date = $('lzoD').value;
    if (!r) { toast('商品を選んでください'); return; }
    if (!(qty > 0)) { toast('出庫数を1以上で入れてください'); return; }
    if (!date) { toast('出庫日を入れてください'); return; }
    if (qty > r.stock && !confirm(`在庫（${r.stock}点）より多く出庫します。よろしいですか？`)) return;
    if (sid !== LZ.sid) { toast('セラーが切り替わりました。もう一度開いてください'); closeSheet(); return; }
    const staff = $('lzoS').value.trim(), dest = $('lzoDest').value.trim();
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
        if (res && res.data) { LZ.D = res.data; await lzSaveCache(); }   // ラザダくんの画面にも反映
        else { LZ.D.manual = (LZ.D.manual || []).concat([{ row: -Date.now(), id: '', ...rec }]); setTimeout(lzLoad, 0); }
      }
      closeSheet(); toast(msg);
    } catch (e) {
      b.disabled = false; b.textContent = '出庫する';
      toast('出庫できませんでした：' + e.message);
    } finally { LZ.writing = false; render(); }
  };
  showSheet();
  setTimeout(() => (presetKey ? $('lzoQ') : $('lzoC')).focus(), 250);
}

// ---- 入庫の登録（ラザダくんの「入庫」タブと同じ。📷でJANを読み、はじめての商品はネットで商品名を探す） ----
function openLzIn() {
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
      <label class="field"><span>商品名</span><input id="lziN" autocomplete="off"></label>
      <label class="field"><span>賞味期限（任意）</span><input id="lziE" autocomplete="off" placeholder="2026/06"></label>
      <div class="two">
        <label class="field"><span>入荷予定数</span><input id="lziP" class="num-in" inputmode="numeric"></label>
        <label class="field"><span>入庫数量</span><input id="lziQ" class="num-in" inputmode="numeric"></label>
      </div>
      <div class="two">
        <label class="field"><span>入荷日</span><input type="date" id="lziD" value="${todayYmd()}"></label>
        <label class="field"><span>担当者</span><input id="lziS" autocomplete="off" value="${esc(lzStore('lastStaff'))}"></label>
      </div>
      <label class="field"><span>備考（任意）</span><input id="lziNote" autocomplete="off"></label>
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
  const find = async () => {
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
    if (entry.inDate && entry.inQty === '') { toast('入荷日を入れたときは入庫数量も入れてください'); return; }
    if (!entry.inDate && entry.planned === '') { toast('入荷待ちで登録するときは入荷予定数を入れてください'); return; }
    if (sid !== LZ.sid) { toast('セラーが切り替わりました。もう一度開いてください'); closeSheet(); return; }
    if (entry.staff) lzStore('lastStaff', entry.staff);
    const b = $('lziGo'); b.disabled = true; b.textContent = 'シートに記録中…';
    LZ.writing = true; render();
    try {
      const res = await lzRun(seller.sheetId, 'addInbound', entry);
      if (sid === LZ.sid) {
        if (res && res.data) { LZ.D = res.data; await lzSaveCache(); }   // ラザダくんの画面にも反映
        else { LZ.D.inbound = (LZ.D.inbound || []).concat([{ row: -Date.now(), ...entry }]); setTimeout(lzLoad, 0); }
      }
      closeSheet();
      toast(entry.inDate ? `${entry.name} を ${entry.inQty}点 入庫しました` : `${entry.name} を入荷待ちとして登録しました`);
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
      if (res && res.data) { LZ.D = res.data; await lzSaveCache(); }
      else { LZ.D.manual = (LZ.D.manual || []).filter(x => x.row !== m.row); setTimeout(lzLoad, 0); }
    }
    toast('手動出庫を取り消しました');
  } catch (e) { toast('取り消せませんでした：' + e.message); }
  finally { LZ.writing = false; render(); }
}


// ほかのファイル（irai.js・irai-zaico.js）から使う部品
export { LZ, lzCode, lzDelOut, lzLoad, lzReset, lzSelect, lzStock, lzStore, openLzIn, openLzOut, renderLz };
