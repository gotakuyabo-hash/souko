// 依頼まとめ管理（irai.html）の「zaico在庫」タブ。共通の部品は irai.js から読み込む
import { doc, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { $, EXPORT_URL, S, SG, closeSheet, db, esc, half, imgTag, openCamera, printPackSheets, render, sgCount, sgHide, showSheet, toNum, toast, ymd } from "./irai.js";
import { lzStore } from "./irai-lazada.js";

// ========== zaicoの在庫（ショップごと）を見る・出庫指示を登録する ==========
// まとまるくん（shipping-format.html）と同じFirebaseの関数を使う（zaicoのAPIキーは関数の中にあり、画面には出ない）
const ZC_LIST_URL = 'https://asia-northeast1-souko-2de57.cloudfunctions.net/apiListZaicoInventories';
const ZC_SHIP_URL = 'https://asia-northeast1-souko-2de57.cloudfunctions.net/apiCreateZaicoShipment';
const ZC_SHOP_URL = 'https://asia-northeast1-souko-2de57.cloudfunctions.net/apiUpdateZaicoShop';   // ショップ名の変更
const ZC_IN_URL = 'https://asia-northeast1-souko-2de57.cloudfunctions.net/apiZaicoInbound';     // 入庫・新規商品の登録
const ZC_LOG_COL = 'zaico_shipment_logs';      // まとまるくんの「zaico出庫履歴」と同じ保存先
const ZC_SHOP_ATTR = 'ショップ名';             // zaicoの追加項目の名前（入っていればこれでショップを分ける）
const ZC_CACHE = 'irai_zaico_inv_v1';
const ZC = { items: [], at: null, loading: null, err: '', hasGroup: false, hasShop: false, shop: '', q: '', filter: 'have', limit: 200, cart: new Map(), sending: false, progress: 0, editMode: false };

// 追加項目（optional_attributes）から値を取り出す。配列 [{name, value}] でも、{名前: 値} でも読めるようにする
const zcText = v => v == null ? '' : typeof v === 'object' ? String(v.name ?? v.title ?? v.label ?? v.value ?? '').trim() : String(v).trim();
function zcAttr(x, name) {
  const a = x.optional_attributes ?? x.optionalAttributes;
  if (Array.isArray(a)) {
    const f = a.find(o => o && zcText(o.name ?? o.title ?? o.label ?? o.optional_attribute_name ?? o.key) === name);
    return f ? zcText(f.value ?? f.val ?? f.content ?? f.text) : '';
  }
  if (a && typeof a === 'object') return zcText(a[name]);
  return '';
}
function zcGroup(x) {
  const g = x.user_group ?? x.userGroup ?? x.group;
  if (Array.isArray(g)) return g.map(zcText).filter(Boolean).join('・');
  return zcText(g);
}
// ショップの分け方：zaicoの「ショップ名」欄だけで分ける（空欄はまとめて「ショップ名なし（不明）」）
const zcKey = x => x.shop ? 's:' + x.shop : '-';
const zcKeyLabel = k => k === '-' ? 'ショップ不明' : k.slice(2);

function zcReadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(ZC_CACHE) || 'null');
    if (c && Array.isArray(c.items) && c.at) { ZC.items = c.items; ZC.at = new Date(c.at); ZC.hasGroup = !!c.hasGroup; ZC.hasShop = !!c.hasShop; ZC.fields = c.fields || null; return true; }
  } catch (e) {}
  return false;
}
async function zcLoad(force) {
  if (!force && !ZC.at) zcReadCache();
  if (ZC.at && !force) { render(); return; }
  if (ZC.loading) return ZC.loading;
  ZC.err = ''; ZC.progress = 0;
  ZC.loading = (async () => {
    await Promise.resolve();   // 先に「読み込み中」を表示してから読み込む
    const all = []; let page = 1, hasGroup = false, hasShop = false, fields = null;
    // zaicoの関数はログインした人だけ使える。ログインのしるし（IDトークン）を付けて送る
    const idToken = await S.user.getIdToken();
    for (let guard = 0; page && guard < 200; guard++) {
      let res, data;
      try { res = await fetch(`${ZC_LIST_URL}?page=${page}&pages=10&idToken=${encodeURIComponent(idToken)}`); }
      catch (e) { throw new Error('zaico在庫一覧の関数につながりませんでした'); }
      try { data = await res.json(); } catch (e) { throw new Error(`zaico在庫一覧の関数から正しい返事がありませんでした（${res.status}）`); }
      if (!data.success) throw new Error(data.error || 'zaicoの在庫一覧を取得できませんでした');
      if (!fields && Array.isArray(data.fields)) fields = data.fields;
      (data.items || []).forEach(x => {
        if ('user_group' in x || 'userGroup' in x || 'group' in x) hasGroup = true;
        if ('optional_attributes' in x || 'optionalAttributes' in x) hasShop = true;
        all.push({ id: String(x.id), title: String(x.title || ''), code: half(x.code || '').trim(), place: String(x.place || '').trim(),
          quantity: x.quantity ?? '', unit: x.unit || '', category: x.category || '', group: zcGroup(x), shop: zcAttr(x, ZC_SHOP_ATTR) });
      });
      ZC.progress = all.length; renderZc();
      page = data.nextPage || null;
    }
    Object.assign(ZC, { items: all, at: new Date(), hasGroup, hasShop, fields });
    try { localStorage.setItem(ZC_CACHE, JSON.stringify({ at: ZC.at.toISOString(), items: all, hasGroup, hasShop, fields })); } catch (e) { console.warn('zaico在庫を端末に保存できませんでした', e); }
  })();
  render();
  try { await ZC.loading; } catch (e) { ZC.err = e.message; } finally { ZC.loading = null; render(); }
}
const zcQty = x => { const n = Number(x.quantity); return isNaN(n) ? 0 : n; };
const zcFmt = n => Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);

function renderZc() {
  if (!S.user) return;
  if (!ZC.at && !ZC.loading && !ZC.err) { zcLoad(false); if (!ZC.at) return; }
  // ショップの選択肢（件数つき）
  const counts = new Map();
  ZC.items.forEach(x => { const k = zcKey(x); counts.set(k, (counts.get(k) || 0) + 1); });
  if (!counts.has('-')) counts.set('-', 0);   // 「ショップ不明」はいつも選べるようにする（いちばん下）
  const keys = [...counts.keys()].sort((a, b) => (a === '-') - (b === '-') || a.localeCompare(b, 'ja'));
  if (!ZC.shop) ZC.shop = lzStore('zcShop');
  if (ZC.shop && ZC.shop !== '*' && (!counts.has(ZC.shop) || !/^(s:|-$)/.test(ZC.shop)) && ZC.items.length) ZC.shop = '';   // 前のグループ選択（g:…）が残っていたら外す
  const sel = $('zcShop');
  const opts = `<option value="">ショップを選んでください</option><option value="*">すべてのショップ</option>` +
    keys.map(k => `<option value="${esc(k)}">${esc(zcKeyLabel(k))}（${counts.get(k)}品目）</option>`).join('');
  if (sel.dataset.sig !== opts) { sel.innerHTML = opts; sel.dataset.sig = opts; }
  sel.value = ZC.shop;

  $('zcMeta').textContent = ZC.loading ? `zaicoから読み込み中…（${ZC.progress}件）` : ZC.at ? `zaico ${ZC.items.length}品目・${ZC.at.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} に読み込み（最新にしたいときは「zaicoから読み直す」）` : '';
  const al = [];
  if (ZC.err) al.push(`zaicoの在庫を読み込めませんでした：${ZC.err}`);
  if (ZC.at && !ZC.loading && !ZC.hasShop)
    al.push('zaico在庫一覧の関数（apiListZaicoInventories）が「追加項目（ショップ名）」を返していないため、ショップごとに分けられません。新しい関数をデプロイしてから「zaicoから読み直す」を押してください。');
  else if (ZC.at && !ZC.loading && ZC.items.length && !ZC.items.some(x => x.shop))
    al.push('zaicoの在庫を読みましたが、ショップ名が入った商品が見つかりませんでした。' + (ZC.fields ? 'zaicoが返した項目：' + ZC.fields.join('、') + '（この内容を送ってもらえれば、読み取り方を合わせます）' : ''));
  $('zcAlerts').innerHTML = al.map(t => `<div class="alert">${esc(t)}</div>`).join('');

  if (!ZC.at) { $('zcList').innerHTML = ZC.loading ? '<div class="loading">zaicoから読み込み中…</div>' : ''; $('zcMore').hidden = true; return; }
  if (!ZC.shop && !ZC.q.trim()) {
    $('zcList').innerHTML = '<div class="empty">上でショップを選ぶと、そのショップの在庫が出ます（検索欄で全ショップから探すこともできます）。</div>';
    $('zcMore').hidden = true; return;
  }
  const words = ZC.q.trim().toLowerCase().split(/[\s　]+/).filter(Boolean).map(w => half(w));
  const list = ZC.items.filter(x =>
    (ZC.shop === '*' || !ZC.shop || zcKey(x) === ZC.shop) &&
    (ZC.filter === 'all' || zcQty(x) > 0 || ZC.cart.has(x.id)) &&
    (!words.length || words.every(w => half(`${x.title} ${x.code} ${x.place} ${x.shop} ${x.category}`).toLowerCase().includes(w))))
    .sort((a, b) => a.title.localeCompare(b.title, 'ja'));
  const total = list.reduce((s, x) => s + zcQty(x), 0);
  const title = ZC.shop && ZC.shop !== '*' ? zcKeyLabel(ZC.shop) : (ZC.shop === '*' ? 'すべてのショップ' : '検索結果（全ショップ）');
  const showShop = ZC.shop === '*' || !ZC.shop;
  $('zcList').innerHTML = list.length ? `<div class="lz-box zc"><div class="lz-h"><b>${esc(title)}</b><span class="sum">${list.length}品目・在庫 ${zcFmt(total)}</span></div>
    ${list.slice(0, ZC.limit).map(x => { const q = zcQty(x), inc = ZC.cart.get(x.id);
      return `<button class="lz-row ${q <= 0 ? 'zero' : ''}" data-zcid="${esc(x.id)}">
      <span class="pimg-wrap">${imgTag(x.code)}<span class="p">${esc(x.title || '（商品名なし）')}</span>${inc ? `<span class="incart">出庫指示 ${inc}</span>` : ''}
        <span class="d" style="display:block">${x.code ? 'JAN ' + esc(x.code) : '<span style="color:var(--late)">バーコードなし</span>'}${x.place ? '・保管場所 ' + esc(x.place) : ''}${showShop ? '・' + esc(zcKeyLabel(zcKey(x))) : ''}</span></span>
      <span class="q">${esc(zcFmt(q))}<small>${esc(x.unit || '')} ${ZC.editMode ? 'タップで変更' : 'タップで出庫指示へ'}</small></span></button>`; }).join('')}</div>`
    : `<div class="empty">${ZC.q ? '当てはまる商品はありません。' : ZC.filter === 'have' ? '在庫のある商品はありません。「すべて」で0の商品も見られます。' : '商品がありません。'}</div>`;
  $('zcMore').hidden = list.length <= ZC.limit;
  $('zcMore').textContent = `さらに表示（残り${list.length - ZC.limit}品目）`;
  $('zcBarN').textContent = `${ZC.cart.size}商品・${[...ZC.cart.values()].reduce((s, n) => s + n, 0)}点`;
}

function zcAdd(id, n) {
  const x = ZC.items.find(v => v.id === String(id)); if (!x) return;
  if (!x.code) { toast('バーコードがない商品は、zaicoに出庫指示を送れません（zaicoでバーコードを登録してください）'); return; }
  const next = (ZC.cart.get(x.id) || 0) + n;
  if (next <= 0) ZC.cart.delete(x.id); else ZC.cart.set(x.id, next);
  toast(`${x.title}（出庫指示 ${ZC.cart.get(x.id) || 0}点）`);
}

// ---- ショップ名・在庫数の変更（zaicoの商品1件を書き換える） ----
function openZcShopEdit(id) {
  const x = ZC.items.find(v => v.id === String(id)); if (!x) return;
  const shops = [...new Set(ZC.items.map(v => v.shop).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
  const q0 = zcQty(x);
  const sh = $('sheet');
  sh.dataset.id = 'zcshop'; sh.dataset.kind = 'zcshop'; sh.dataset.dirty = '1'; sh.dataset.f = 'zc';
  sh.innerHTML = `
    <div class="sheet-h"><div><h2>ショップ名・在庫数を変更</h2><div class="sub">${esc(x.title)}</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button></div>
    <dl>
      <dt>バーコード</dt><dd>${esc(x.code || '（なし）')}</dd>
      <dt>今のショップ名</dt><dd>${x.shop ? esc(x.shop) : '<span class="hint" style="margin:0">（空欄）</span>'}</dd>
      <dt>今の在庫数</dt><dd>${esc(zcFmt(q0))}${esc(x.unit || '')}<span class="hint" style="margin:0">（${ZC.at ? esc(ZC.at.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) + ' に読み込み' : ''}）</span></dd>
    </dl>
    <div class="lotform">
      <label class="field"><span>ショップ名（一覧から選ぶか、入力）</span><input id="zcsN" list="zcsList" autocomplete="off" value="${esc(x.shop)}"></label>
      <datalist id="zcsList">${shops.map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <label class="field"><span>在庫数</span><input id="zcsQ" class="num-in" inputmode="decimal" value="${esc(zcFmt(q0))}"></label>
      <p class="hint" id="zcsDiff"></p>
      <p class="hint">変えた項目だけをzaicoに書き換えます。在庫数は、読み込んだあとにzaicoで入出庫があった場合は書き換えずに止まります（その入出庫を消さないため）。</p>
      <div class="actions"><button class="primary" id="zcsSave" style="background:var(--zc)">zaicoに保存</button>
        ${x.shop ? '<button class="mini danger" id="zcsClear">ショップ名を消す</button>' : ''}</div>
      <div class="actions" style="margin-top:18px;justify-content:flex-end"><button class="mini danger" id="zcsDel">この商品をzaicoから削除</button></div>
    </div>`;
  const diff = () => {
    const t = half($('zcsQ').value).replace(/,/g, '').trim(), n = Number(t);
    $('zcsDiff').textContent = t === '' || isNaN(n) ? '' : n === q0 ? '' : `在庫数を ${zcFmt(q0)} → ${zcFmt(n)}（${n > q0 ? '+' : ''}${zcFmt(n - q0)}）にします`;
  };
  $('closeSheet').onclick = closeSheet;
  $('zcsQ').oninput = diff;
  $('zcsSave').onclick = () => {
    const t = half($('zcsQ').value).replace(/,/g, '').trim(), n = Number(t);
    if (t === '' || isNaN(n) || n < 0) { toast('在庫数は0以上の数で入れてください'); return; }
    zcSaveItem(x, { shop: $('zcsN').value.trim(), quantity: n });
  };
  if ($('zcsClear')) $('zcsClear').onclick = () => { if (confirm(`「${x.title}」のショップ名を消して、空欄にしますか？`)) zcSaveItem(x, { shop: '' }); };
  $('zcsDel').onclick = () => zcDeleteItem(x);
  [$('zcsN'), $('zcsQ')].forEach(el => el.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('zcsSave').click(); } });
  showSheet();
  setTimeout(() => { $('zcsQ').focus(); $('zcsQ').select(); }, 250);
}
async function zcSaveItem(x, want) {
  const q0 = zcQty(x), body = { inventoryId: x.id };
  if ('shop' in want && want.shop !== x.shop) {
    if (want.shop && !ZC.items.some(v => v.shop === want.shop) && !confirm(`「${want.shop}」は、まだどの商品にも使われていないショップ名です。新しいショップとして登録しますか？`)) return;
    body.shop = want.shop;
  }
  if ('quantity' in want && want.quantity !== q0) {
    if (!confirm(`「${x.title}」の在庫数を ${zcFmt(q0)} → ${zcFmt(want.quantity)} に変更します。よろしいですか？`)) return;
    body.quantity = want.quantity; body.expectQuantity = q0;
  }
  if (!('shop' in body) && !('quantity' in body)) { closeSheet(); return; }
  const b = $('zcsSave'); b.disabled = true; b.textContent = '保存中…';
  try {
    const idToken = await S.user.getIdToken();
    let res, data;
    try {
      res = await fetch(ZC_SHOP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken }, body: JSON.stringify(body) });
    } catch (e) { throw new Error('変更用の関数につながりませんでした（関数がデプロイされているか確認してください）'); }
    try { data = await res.json(); } catch (e) { throw new Error(`関数から正しい返事がありませんでした（${res.status}）`); }
    if (data.conflict && data.currentQuantity != null) {   // 読み込んだあとに入出庫があった → 画面の数量を最新にして、もう一度入れてもらう
      x.quantity = data.currentQuantity; zcSaveCache(); render(); openZcShopEdit(x.id);
      alert(data.error); return;
    }
    if (!data.success) throw new Error(data.error || '変更できませんでした');
    if ('shop' in body) x.shop = data.shop ?? body.shop;
    if ('quantity' in body) x.quantity = data.quantity ?? body.quantity;
    zcSaveCache();
    closeSheet();
    toast([('shop' in body) ? (body.shop ? `ショップ名を「${body.shop}」に` : 'ショップ名を空欄に') : '', ('quantity' in body) ? `在庫数を ${zcFmt(Number(x.quantity))} に` : ''].filter(Boolean).join('、') + 'しました');
    render();
  } catch (e) {
    b.disabled = false; b.textContent = 'zaicoに保存';
    toast('保存できませんでした：' + e.message);
  }
}
// ---- 削除（元に戻せないので、在庫が残っているときは「削除」と入力してもらう） ----
async function zcDeleteItem(x) {
  const q0 = zcQty(x);
  const head = `「${x.title}」をzaicoから削除します。\n${x.code ? 'バーコード ' + x.code + '　' : ''}在庫 ${zcFmt(q0)}${x.unit || ''}${x.shop ? '　ショップ ' + x.shop : ''}\n\n削除すると元に戻せません（削除前の内容は記録に残します）。`;
  if (q0 > 0) {
    const t = prompt(head + `\n\n⚠ まだ在庫が ${zcFmt(q0)}${x.unit || ''} 残っています。\nそれでも削除する場合は「削除」と入力してください。`, '');
    if (t === null) return;
    if (t.trim() !== '削除') { toast('「削除」と入力されなかったので、削除しませんでした'); return; }
  } else if (!confirm(head + '\n\n削除してよろしいですか？')) return;
  const b = $('zcsDel'); b.disabled = true; b.textContent = '削除中…';
  try {
    const idToken = await S.user.getIdToken();
    let res, data;
    try {
      res = await fetch(ZC_SHOP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken }, body: JSON.stringify({ inventoryId: x.id, delete: true, expectQuantity: q0 }) });
    } catch (e) { throw new Error('変更用の関数につながりませんでした（関数がデプロイされているか確認してください）'); }
    try { data = await res.json(); } catch (e) { throw new Error(`関数から正しい返事がありませんでした（${res.status}）`); }
    if (data.conflict && data.currentQuantity != null) {   // 読み込んだあとに入出庫があった → 最新の数量で確かめ直してもらう
      x.quantity = data.currentQuantity; zcSaveCache(); render(); openZcShopEdit(x.id);
      alert(data.error); return;
    }
    if (!data.success) throw new Error(data.error || '削除できませんでした');
    ZC.items = ZC.items.filter(v => v.id !== x.id);
    ZC.cart.delete(x.id);
    zcSaveCache();
    closeSheet();
    toast(`「${x.title}」を削除しました`);
    render();
  } catch (e) {
    b.disabled = false; b.textContent = 'この商品をzaicoから削除';
    toast('削除できませんでした：' + e.message);
  }
}
// ---- 入庫の登録（📷でJANを読む → zaicoにあれば入庫、なければ新しい商品として登録） ----
async function zcPost(url, body) {
  const idToken = await S.user.getIdToken();
  let res, data;
  try { res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken }, body: JSON.stringify(body) }); }
  catch (e) { throw new Error('zaicoの関数につながりませんでした（関数がデプロイされているか確認してください）'); }
  try { data = await res.json(); } catch (e) { throw new Error(`関数から正しい返事がありませんでした（${res.status}）`); }
  return data;
}
function openZcIn(presetCode) {
  if (!ZC.at) { toast('zaicoの在庫を読み込み中です。少し待ってください'); return; }
  const shops = [...new Set(ZC.items.map(v => v.shop).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
  const defShop = ZC.shop && ZC.shop.startsWith('s:') ? ZC.shop.slice(2) : '';
  const sh = $('sheet');
  sh.dataset.id = 'zcin'; sh.dataset.kind = 'zcin'; sh.dataset.dirty = '1'; sh.dataset.f = 'zc';
  sh.innerHTML = `
    <div class="sheet-h"><div><h2>zaicoに入庫を登録</h2><div class="sub">JANを読むか商品名で探すと、zaicoにある商品なら入庫、ない商品なら新しく登録します</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button></div>
    <div class="lotform">
      <label class="field"><span>バーコード（JAN）または商品名</span>
        <div class="hk-code"><input id="zciC" autocomplete="off" placeholder="読むか、入力して候補から選ぶ" value="${esc(presetCode || '')}"><button class="mini" id="zciCam" aria-label="カメラでJANを読む">📷</button></div></label>
      <div id="zciBody"><p class="hint">バーコードを読むか、商品名の一部を入れると、zaicoにある商品が候補に出ます。</p></div>
      <div class="actions" style="margin-top:14px"><button class="mini" id="zciNew">＋新しい商品を登録（バーコードを手で入れる・バーコードなし）</button></div>
    </div>`;
  $('closeSheet').onclick = closeSheet;
  const body = $('zciBody');
  let cur = null;   // 入庫する商品（zaicoにある商品）

  const showAdd = x => {
    cur = x;
    const q0 = zcQty(x);
    body.innerHTML = `
      <div class="hk" style="border-color:var(--zc)">
        <div class="pimg-wrap">${imgTag(x.code)}<b>${esc(x.title)}</b>
          <div class="hint" style="margin:2px 0 0">${x.code ? 'JAN ' + esc(x.code) : 'バーコードなし'}${x.shop ? '・' + esc(x.shop) : ''}${x.place ? '・保管場所 ' + esc(x.place) : ''}・今の在庫 <b>${esc(zcFmt(q0))}</b>${esc(x.unit || '')}</div></div>
      </div>
      <label class="field"><span>入庫する数</span><input id="zciQ" class="num-in" inputmode="numeric"></label>
      <p class="hint" id="zciDiff"></p>
      <label class="field"><span>メモ（任意・入荷元など）</span><input id="zciM" autocomplete="off"></label>
      <div class="actions"><button class="primary" id="zciGo" style="background:var(--zc)">zaicoに入庫する</button></div>
      <p class="hint">zaicoの「入庫」として記録するので、zaicoの入出庫の履歴にも残ります。</p>`;
    $('zciQ').oninput = () => { const n = toNum($('zciQ').value); $('zciDiff').textContent = n ? `在庫 ${zcFmt(q0)} → ${zcFmt(q0 + n)}` : ''; };
    $('zciQ').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('zciGo').click(); } };
    $('zciGo').onclick = () => doAdd(x, toNum($('zciQ').value), $('zciM').value.trim());
    setTimeout(() => $('zciQ').focus(), 50);
  };

  const doAdd = async (x, n, memo) => {
    if (!(n > 0)) { toast('入庫する数を1以上で入れてください'); return; }
    const q0 = zcQty(x), b = $('zciGo');
    b.disabled = true; b.textContent = '入庫中…';
    try {
      const d = await zcPost(ZC_IN_URL, { mode: 'add', inventoryId: x.id, quantity: n, expectQuantity: q0, memo });
      if (d.conflict && d.currentQuantity != null) { x.quantity = d.currentQuantity; zcSaveCache(); render(); showAdd(x); alert(d.error); return; }
      if (d.purchaseFailed) {
        // 入庫の記録を作れなかったとき：在庫数を直接足すかを選んでもらう
        if (!confirm(`${d.error}\n\n代わりに、在庫数を直接 ${zcFmt(q0)} → ${zcFmt(q0 + n)} に書き換えますか？\n（zaicoの入出庫の履歴には「入庫」として残りません）`)) { b.disabled = false; b.textContent = 'zaicoに入庫する'; return; }
        const u = await zcPost(ZC_SHOP_URL, { inventoryId: x.id, quantity: q0 + n, expectQuantity: q0 });
        if (u.conflict && u.currentQuantity != null) { x.quantity = u.currentQuantity; zcSaveCache(); render(); showAdd(x); alert(u.error); return; }
        if (!u.success) throw new Error(u.error || '書き換えられませんでした');
        x.quantity = u.quantity ?? q0 + n;
      } else if (!d.success) {
        if (d.purchaseCreated) { x.quantity = d.quantity ?? x.quantity; zcSaveCache(); render(); closeSheet(); alert(d.error); return; }
        throw new Error(d.error || '入庫できませんでした');
      } else {
        x.quantity = d.quantity ?? q0 + n;
      }
      zcSaveCache(); render();
      toast(`${x.title} を ${n}点 入庫しました（在庫 ${zcFmt(Number(x.quantity))}）`);
      // 続けて次の商品を読めるようにする
      cur = null; $('zciC').value = ''; body.innerHTML = '<p class="hint">続けて次のバーコードを読めます。</p>'; $('zciC').focus();
    } catch (e) {
      b.disabled = false; b.textContent = 'zaicoに入庫する';
      toast('入庫できませんでした：' + e.message);
    }
  };

  const showNew = code => {
    cur = null;
    body.innerHTML = `
      <div class="alert" style="margin-top:8px">${code ? 'zaicoにこのバーコードの商品がありません。新しい商品として登録します。' : '新しい商品を登録します。'}</div>
      ${code ? '' : `<label class="field"><span>バーコード（JAN・型番など。なければ空のまま）</span><input id="zcnC" autocomplete="off"></label>`}
      <label class="field"><span>商品名</span><div class="hk-code"><input id="zcnT" autocomplete="off"><button class="mini" id="zcnFind">🔍 検索</button></div></label>
      <div class="hk-hits" id="zcnHits"></div>
      <label class="field"><span>ショップ名</span><input id="zcnS" list="zcnShops" autocomplete="off" value="${esc(defShop)}"></label>
      <datalist id="zcnShops">${shops.map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <div class="two">
        <label class="field"><span>数量（入庫する数）</span><input id="zcnQ" class="num-in" inputmode="numeric"></label>
        <label class="field"><span>保管場所（任意）</span><input id="zcnP" autocomplete="off"></label>
      </div>
      <div class="actions"><button class="primary" id="zcnGo" style="background:var(--zc)">zaicoに新しく登録する</button></div>`;
    const codeNow = () => code || ($('zcnC') ? half($('zcnC').value).replace(/\s/g, '') : '');
    const find = async () => {
      const box = $('zcnHits'), btn = $('zcnFind');
      const code = codeNow();
      if (!code) { toast('バーコードを入れると、ネットで商品名を探せます'); return; }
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
          $('zcnT').value = r.items[+b.dataset.i].clean || r.items[+b.dataset.i].name; box.innerHTML = '';
          (($('zcnS').value ? $('zcnQ') : $('zcnS'))).focus();
        });
      } catch (e) { toast('検索できませんでした。少し待ってから、もう一度お試しください'); }
      finally { btn.disabled = false; btn.textContent = '🔍 検索'; }
    };
    $('zcnFind').onclick = find;
    $('zcnGo').onclick = async () => {
      const title = $('zcnT').value.trim(), shop = $('zcnS').value.trim(), n = toNum($('zcnQ').value), place = $('zcnP').value.trim();
      const code = codeNow();
      if (!title) { toast('商品名を入れてください'); return; }
      if (code && ZC.items.some(v => v.code === code)) { toast('このバーコードの商品は、もうzaicoにあります。入庫に切り替えます'); showAdd(ZC.items.find(v => v.code === code)); return; }
      if (!code && !confirm('バーコードなしで登録します。zaicoへの出庫指示（まとまるくん・依頼くん）はバーコードで探すため、この商品は出庫指示に使えません。よろしいですか？')) return;
      if (!shop && !confirm('ショップ名が空です。このまま登録しますか？（あとで「ショップ名・在庫数を変更」から入れられます）')) return;
      if (!confirm(`zaicoに新しい商品を登録します。\n\n${title}\n${code ? 'バーコード ' + code : 'バーコードなし'}${shop ? '\nショップ ' + shop : ''}\n数量 ${n}`)) return;
      const b = $('zcnGo'); b.disabled = true; b.textContent = '登録中…';
      try {
        const d = await zcPost(ZC_IN_URL, { mode: 'create', title, code, shop, place, quantity: n });
        if (d.exists && d.item) {   // ほかの人がすでに作っていた → その商品への入庫に切り替える
          let x = ZC.items.find(v => v.id === String(d.inventoryId));
          if (!x) { x = { ...d.item, id: String(d.inventoryId), group: '' }; ZC.items.push(x); zcSaveCache(); render(); }
          toast(d.error); showAdd(x); return;
        }
        if (!d.success) throw new Error(d.error || '登録できませんでした');
        ZC.items.push({ ...d.item, id: String(d.inventoryId), group: '' });
        zcSaveCache(); render();
        if (d.warning) alert(d.warning);
        toast(`「${title}」をzaicoに登録しました（数量 ${n}）`);
        $('zciC').value = ''; body.innerHTML = '<p class="hint">続けて次のバーコードを読めます。</p>'; $('zciC').focus();
      } catch (e) {
        b.disabled = false; b.textContent = 'zaicoに新しく登録する';
        toast('登録できませんでした：' + e.message);
      }
    };
    if (code) find();   // はじめての商品は、すぐにネットで商品名を探す
    else setTimeout(() => $('zcnC').focus(), 50);
  };

  // 候補：zaicoの商品（上で選んでいるショップの商品を先に出す）
  const zcSuggest = {
    list: () => { const mine = x => ZC.shop && ZC.shop !== '*' && zcKey(x) === ZC.shop;
      return ZC.items.slice().sort((a, b) => mine(b) - mine(a) || a.title.localeCompare(b.title, 'ja'))
        .map(x => ({ name: x.title, code: x.code, extra: x.shop, qty: zcFmt(zcQty(x)), data: x,
          sub: [x.code ? 'JAN ' + x.code : 'バーコードなし', zcKeyLabel(zcKey(x)), x.place].filter(Boolean).join('・') })); },
    head: 'zaicoにある商品', needText: true
  };
  SG.set('zciC', { ...zcSuggest, pick: x => { $('zciC').value = x.code || ''; showAdd(x); } });
  SG.set('zcnT', { ...zcSuggest, head: 'zaicoにある商品（選ぶと、その商品への入庫に切り替わります）', quiet: true,
    pick: x => { $('zciC').value = x.code || ''; toast('zaicoにある商品への入庫に切り替えました'); showAdd(x); } });

  const lookup = () => {
    // 商品名を入れてEnterを押したとき、商品名をバーコードとして登録しないようにする
    const raw = $('zciC').value.trim();
    if (/[^\x20-\x7e０-９Ａ-Ｚａ-ｚ　]/.test(raw) || (sgCount() && !/^[0-9０-９\s]+$/.test(raw) && !ZC.items.some(x => x.code === half(raw).replace(/\s/g, '')))) {
      toast(sgCount() ? '候補から商品を選んでください' : '当てはまる商品がありません。「＋新しい商品を登録」から登録できます'); return;
    }
    sgHide();
    const c = half($('zciC').value).replace(/\s/g, '');
    if ($('zciC').value !== c) $('zciC').value = c;
    if (!c) return;
    const hits = ZC.items.filter(x => x.code === c);
    if (!hits.length) { showNew(c); return; }
    if (hits.length === 1) { showAdd(hits[0]); return; }
    // 同じバーコードがショップ違いで複数あるとき：選んでもらう
    body.innerHTML = '<p class="hint">同じバーコードの商品が複数あります。入庫する商品を選んでください。</p>' +
      hits.map(x => `<button class="hk-hit" data-zid="${esc(x.id)}">${imgTag(x.code)}<span>${esc(x.title)}<small>${esc(zcKeyLabel(zcKey(x)))}・在庫 ${esc(zcFmt(zcQty(x)))}</small></span></button>`).join('');
    body.querySelectorAll('[data-zid]').forEach(b => b.onclick = () => showAdd(hits.find(x => x.id === b.dataset.zid)));
  };
  $('zciC').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); lookup(); } };
  $('zciCam').onclick = () => openCamera(code => { $('zciC').value = code; lookup(); });
  $('zciNew').onclick = () => { $('zciC').value = ''; showNew(''); };
  showSheet();
  if (presetCode) lookup(); else setTimeout(() => $('zciC').focus(), 250);
}

function zcSaveCache() {
  try { localStorage.setItem(ZC_CACHE, JSON.stringify({ at: ZC.at.toISOString(), items: ZC.items, hasGroup: ZC.hasGroup, hasShop: ZC.hasShop, fields: ZC.fields })); } catch (e) {}
}

// 出庫指示の内容を確認して送信
function openZcCart() {
  if (!ZC.cart.size) return;
  const sh = $('sheet');
  sh.dataset.id = 'zc'; sh.dataset.kind = 'zc'; sh.dataset.dirty = '1'; sh.dataset.f = 'zc';
  const lines = [...ZC.cart].map(([id, n]) => ({ x: ZC.items.find(v => v.id === id), n })).filter(l => l.x);
  const shops = [...new Set(lines.map(l => zcKeyLabel(zcKey(l.x))))];
  const defName = (shops.length === 1 && shops[0] !== zcKeyLabel('-') ? shops[0] : '') || lzStore('zcCustomer');
  sh.innerHTML = `
    <div class="sheet-h"><div><h2>zaicoに出庫指示を登録</h2><div class="sub">${esc(shops.join('、'))}　${lines.length}商品</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button></div>
    <div class="lotform">
      <div id="zcLines">${lines.map(({ x, n }) => `<div class="zc-line ${n > zcQty(x) ? 'over' : ''}" data-id="${esc(x.id)}">
        <div class="lbl">${esc(x.title)}<small>JAN ${esc(x.code)}${x.place ? '・' + esc(x.place) : ''}・在庫 ${esc(zcFmt(zcQty(x)))}${n > zcQty(x) ? '（在庫より多い）' : ''}</small></div>
        <input class="zc-n" inputmode="numeric" value="${n}" aria-label="${esc(x.title)}の数量">
        <button class="mini zc-del" aria-label="外す">×</button></div>`).join('')}</div>
      <label class="field"><span>zaicoの取引先名</span><input id="zcCust" value="${esc(defName)}" placeholder="例：ショップ名・セラー名"></label>
      <p class="hint">出庫予定日などは、まとまるくんの送信と同じ設定でzaicoに登録されます。登録した内容は、まとまるくんの「zaico出庫履歴」タブにも残ります。</p>
      <label class="oid-toggle"><input type="checkbox" id="zcPrint" checked> 送信後に検品書を印刷する</label>
      <div class="actions"><button class="primary" id="zcSend" style="background:var(--zc)">zaicoに出庫指示を送信</button></div>
    </div>`;
  $('closeSheet').onclick = () => { zcSyncCart(); closeSheet(); render(); };
  $('zcLines').onclick = e => { const b = e.target.closest('.zc-del'); if (!b) return; const row = b.closest('.zc-line'); ZC.cart.delete(row.dataset.id); row.remove(); if (!ZC.cart.size) { closeSheet(); render(); } };
  $('zcSend').onclick = zcSend;
  showSheet();
}
function zcSyncCart() {
  document.querySelectorAll('#zcLines .zc-line').forEach(r => { const n = toNum(r.querySelector('.zc-n').value); if (n > 0) ZC.cart.set(r.dataset.id, n); else ZC.cart.delete(r.dataset.id); });
}

async function zcSend() {
  if (ZC.sending) return;
  zcSyncCart();
  const lines = [...ZC.cart].map(([id, n]) => ({ x: ZC.items.find(v => v.id === id), n })).filter(l => l.x && l.n > 0 && l.x.code);
  if (!lines.length) { toast('送る商品がありません'); return; }
  const customerName = $('zcCust').value.trim() || '保管品出庫';
  const over = lines.filter(l => l.n > zcQty(l.x));
  if (!confirm(`取引先「${customerName}」として、${lines.length}商品・${lines.reduce((s, l) => s + l.n, 0)}点の出庫指示をzaicoに登録しますか？` +
    (over.length ? `\n\n※在庫より多い商品があります：\n${over.map(l => `・${l.x.title}（在庫 ${zcFmt(zcQty(l.x))}／出庫 ${l.n}）`).join('\n')}` : ''))) return;
  lzStore('zcCustomer', customerName);
  const shouldPrint = $('zcPrint') ? $('zcPrint').checked : true;
  // まとまるくんと同じ形で送る（棚番がzaicoにない商品は「-」）
  const items = lines.map(({ x, n }) => ({ barcode: x.code, productName: x.title, orderQty: n, multiplier: 1, shelfNumber: x.place || '-', pickCount: n, inventoryId: x.id, status: 'REGISTERED' }));
  // zaicoの関数はログインした人だけ使える（送る前にログインのしるしを用意。ここで失敗しても何も送っていない）
  let idToken;
  try { idToken = await S.user.getIdToken(); }
  catch (e) { toast('ログインを確認できないため、送信していません。ログインし直してください'); return; }
  ZC.sending = true;
  const b = $('zcSend'); b.disabled = true; b.textContent = '送信中…';
  try {
    let res, data;
    try {
      res = await fetch(ZC_SHIP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items, customerName, idToken }) });
      data = await res.json();
    } catch (err) {
      await zcSaveLog({ kind: 'network', customerName, items, errorMessage: '通信エラー：' + err.message });
      alert('通信エラーになりました。zaicoに登録されたか分からないため、続けて送り直さないでください（二重に出庫される可能性があります）。\nzaicoの出庫一覧を確認してください。（まとまるくんの「zaico出庫履歴」に記録しました）');
      ZC.cart.clear(); closeSheet(); return;
    }
    const failures = zcFailures(data, items);
    if (data.success) {
      const registered = Number(data.count), hasCount = data.count !== undefined && data.count !== null && !isNaN(registered);
      const gap = !failures.length && hasCount && registered < items.length ? items.length - registered : 0;
      await zcSaveLog({ kind: 'success', customerName, slipNum: data.slipNum, items, failures, unknownGap: gap, registered: hasCount ? registered : null });
      let msg = `zaicoに出庫指示を登録しました。\n伝票番号：${data.slipNum || '-'}（${hasCount ? registered : items.length}明細）`;
      if (failures.length) msg += `\n\n【登録できなかった商品 ${failures.length}件】\n${failures.map(f => `・${f.productName || f.barcode}${f.reason ? `（${f.reason}）` : ''}`).join('\n')}\n※まとまるくんの「zaico出庫履歴」に未対応として残しました。`;
      else if (gap) msg += `\n\n【注意】${items.length}明細のうち${gap}明細が登録されていません。zaicoの伝票を確認してください。`;
      alert(msg);
      ZC.cart.clear(); closeSheet();
      if (shouldPrint) {
        const failedCodes = new Set(failures.map(f => String(f.barcode || '')).filter(Boolean));
        const printLines = lines.filter(({ x }) => !failedCodes.has(String(x.code || '')));
        if (printLines.length) {
          printPackSheets([{
            orderId: data.slipNum ? String(data.slipNum) : `${customerName} ${ymd(new Date())}`,
            src: 'zc',
            sub: [customerName, data.slipNum ? ymd(new Date()) : ''].filter(Boolean).join(' '),
            items: printLines.map(({ x, n }) => ({ code: x.code || '', name: x.title || '', qty: n, shelf: x.place || '-', unknown: !x.code }))
          }], 'zaico在庫（出庫指示）');
        }
      }
    } else {
      await zcSaveLog({ kind: 'error', customerName, slipNum: data.slipNum || '', items, failures, errorMessage: data.error || '送信できませんでした' });
      toast('送信できませんでした：' + (data.error || ''));
      b.disabled = false; b.textContent = 'zaicoに出庫指示を送信';
    }
  } finally { ZC.sending = false; render(); }
}
// 関数から返ってきた「登録できなかった商品」（まとまるくんと同じ読み方）
function zcFailures(data, sent) {
  const raw = [];
  ['missingBarcodes', 'notFound', 'not_found', 'skipped', 'skippedItems', 'failed', 'failedItems', 'missing', 'missingItems', 'unregistered', 'errors']
    .forEach(k => { if (Array.isArray(data && data[k])) raw.push(...data[k]); });
  const by = new Map(sent.map(it => [String(it.barcode), it])), seen = new Set(), out = [];
  raw.forEach(x => {
    const o = x && typeof x === 'object';
    const bc = String(o ? (x.barcode || x.code || x.jan || '') : (x || '')).trim();
    let name = o ? String(x.productName || x.title || x.name || '').trim() : '';
    const reason = o ? String(x.reason || x.message || x.error || '').trim() : '';
    const hit = bc ? by.get(bc) : null;
    if (!name && hit) name = hit.productName;
    const k = bc || name; if (!k || seen.has(k)) return; seen.add(k);
    out.push({ barcode: bc, productName: name, shelfNumber: hit ? hit.shelfNumber : '', pickCount: hit ? hit.pickCount : '', reason });
  });
  return out;
}
// まとまるくんの「zaico出庫履歴」（zaico_shipment_logs）に同じ形で残す
async function zcSaveLog({ kind, customerName, slipNum = '', items, failures = [], unknownGap = 0, registered = null, errorMessage = '' }) {
  const now = new Date(), fail = new Map(failures.filter(f => f.barcode).map(f => [String(f.barcode), f]));
  const rows = items.map(it => {
    const base = { barcode: it.barcode, productName: it.productName, shelfNumber: it.shelfNumber, pickCount: it.pickCount, orderQty: it.orderQty, multiplier: 1 };
    const f = fail.get(String(it.barcode));
    if (kind === 'network') return { ...base, result: 'check', reason: '通信エラーのため、zaicoに登録されたか不明です' };
    if (kind === 'error') return { ...base, result: 'failed', reason: (f && f.reason) || errorMessage };
    if (f) return { ...base, result: 'failed', reason: f.reason || 'zaicoに商品がないなどの理由で登録されませんでした' };
    if (unknownGap) return { ...base, result: 'check', reason: `送信${items.length}明細のうち${unknownGap}明細が未登録。どれが未登録かzaicoで確認してください` };
    return { ...base, result: 'registered', reason: '' };
  });
  const cnt = r => rows.filter(x => x.result === r).length;
  const counts = { registered: cnt('registered'), failed: cnt('failed'), notSent: 0, check: cnt('check') };
  const pad = n => String(n).padStart(2, '0');
  const date = ymd(now);
  const log = {
    id: `${date.replace(/-/g, '')}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: now.toISOString(), date, customerName, slipNum: slipNum ? String(slipNum) : '',
    status: kind === 'success' ? (counts.failed || counts.check ? 'partial' : 'ok') : 'error',
    kind, errorMessage, sentCount: items.length, registeredCountFromZaico: registered, counts,
    sourceFiles: ['依頼まとめ管理（zaico在庫）'], by: S.user ? S.user.email : '', handled: false, items: rows
  };
  // オフラインだと setDoc はネットが戻るまで終わらないため、8秒で待つのをやめる（書き込みは端末に残り、ネットが戻れば送られる）
  try {
    await Promise.race([
      setDoc(doc(db, ZC_LOG_COL, log.id), log),
      new Promise((_, rej) => setTimeout(() => rej(new Error('保存の待ち時間を過ぎました')), 8000))
    ]);
    return true;
  }
  catch (e) { console.warn('zaico出庫履歴を保存できませんでした', e); return false; }
}


// ほかのファイル（irai.js）から使う部品
export { ZC, openZcCart, openZcIn, openZcShopEdit, renderZc, zcAdd, zcKey, zcLoad };
