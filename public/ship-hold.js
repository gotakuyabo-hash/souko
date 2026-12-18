/* =============================================================
   出荷保留（共通部品）ship-hold.js
   OrderID（受注番号）で出荷を止める。止めた注文は梱包くんで赤く止まり、
   まとまるくん・チェックリストの出荷通知CSVにも入らない（欠品の保留と同じ記録）。

   保存先：Firestore の settings/ship_holds（1つのドキュメント）
     holds.{キー}：保留中
       梱包くんの「欠品で保留」 … { orderNo, at, atSec, by, date, missing }
       この部品・コックピット  … { orderNo, at, atSec, by, date, kind:'manual', reason, src, srcName, notify }
         notify:false … 出荷通知CSVを使わない注文（ShopeeのOrderIDなど）。解除しても carry に入れない
     carry.{キー}：保留を解除した注文（次の出荷通知CSVに入れる。notify:false の注文は入れない）
     キーは ShipKeys.cancelKey（梱包くん・依頼くんのキャンセルと同じ形）

   使っているアプリ：分割くん Medicarry（bunkatuedaban）・分割くん吉原（bunkatusku）
     <script src="ship-keys.js"></script>
     <script src="ship-hold.js"></script>
     ShipHold.mount({ panel: 要素, banner: 要素, src: 'medi', srcName: '分割くん Medicarry', notify: false })
     ShipHold.setOrders([OrderID, …])   … 読み込んだパッキングリストの注文（バナーに保留中のものを出す）
     ShipHold.isHeld(OrderID)           … 保留中なら記録、なければ null
     ShipHold.slipHtml(OrderID)         … 検品書に載せる「出荷保留」の表示（なければ ''）
     ShipHold.onChange(関数)            … 保留の一覧が変わったとき

   ログイン：梱包くんと同じ社内のGoogleアカウント（同じサイトなら、梱包くんでログインしていればそのまま使える）
   読み取り：開いたときに1回＋保留が変わったときだけ
   ============================================================= */
(function (global) {
  'use strict';
  const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const keyOf = v => (global.ShipKeys && ShipKeys.cancelKey)
    ? ShipKeys.cancelKey(v)
    : String(v || '').normalize('NFKC').replace(/[\s　\-‐－−ー―]/g, '').toUpperCase();
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const when = s => {
    const d = new Date(s); if (!s || isNaN(d)) return '';
    const p = n => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  };

  const st = { holds: {}, user: null, ready: false, err: '', orders: [], opt: {}, cbs: [], m: null, booting: null, watching: false };

  // ページの Firebase（initializeApp 済みのもの）をそのまま使う
  function boot() {
    if (st.booting) return st.booting;
    st.booting = (async () => {
      const [appMod, fsMod, authMod] = await Promise.all([
        import(FB + 'firebase-app.js'), import(FB + 'firebase-firestore.js'), import(FB + 'firebase-auth.js')
      ]);
      for (let i = 0; i < 100 && !appMod.getApps().length; i++) await new Promise(r => setTimeout(r, 100));
      if (!appMod.getApps().length) throw new Error('Firebaseの準備ができていません');
      const app = appMod.getApp();
      st.m = { fs: fsMod, auth: authMod, db: fsMod.getFirestore(app), a: authMod.getAuth(app) };
      authMod.onAuthStateChanged(st.m.a, u => { st.user = u; if (u) watch(); render(); });
    })().catch(e => { st.err = 'Firebaseを読み込めませんでした：' + e.message; st.booting = null; render(); });
    return st.booting;
  }
  function watch() {
    if (st.watching) return; st.watching = true;
    const { fs, db } = st.m;
    fs.onSnapshot(fs.doc(db, 'settings', 'ship_holds'), snap => {
      st.holds = (snap.exists() && snap.data().holds) || {};
      st.ready = true; st.err = '';
      render(); st.cbs.forEach(f => { try { f(); } catch (e) { console.warn(e); } });
    }, e => {
      st.watching = false;
      st.err = e.code === 'permission-denied' ? 'Firestoreのルールで settings/ship_holds の読み書きが許可されていません（このアカウント：' + (st.user && st.user.email || '') + '）' : '保留の一覧を読めませんでした：' + e.message;
      render();
    });
  }
  async function login() {
    await boot(); if (!st.m) return;
    const p = new st.m.auth.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
    try { await st.m.auth.signInWithPopup(st.m.a, p); }
    catch (e) { if (!/popup-closed|cancelled-popup/.test(e.code || '')) alert('ログインできませんでした：' + e.message); }
  }

  // OrderIDをまとめて保留にする
  async function hold(orderNos, reason) {
    if (!st.user) throw new Error('Googleでログインしてください');
    const { fs, db } = st.m, now = new Date(), upd = {}, carryDel = {};
    // 同じキーになるOrderIDは1件にまとめる（ABC-123 と ABC123 など）
    const seen = new Set(), list = [];
    orderNos.map(v => String(v || '').normalize('NFKC').trim()).forEach(v => {
      const k = keyOf(v); if (k.length >= 4 && !seen.has(k)) { seen.add(k); list.push(v); }
    });
    list.forEach(no => {
      carryDel[keyOf(no)] = fs.deleteField();   // 解除済み（carry）に残っていたら消す＝保留中は出荷通知CSVに入れない
      upd[keyOf(no)] = { orderNo: no, at: now.toISOString(), atSec: Math.floor(now / 1000), by: st.user.email || '', date: todayStr(),
        kind: 'manual', reason: String(reason || '').trim().slice(0, 200), src: st.opt.src || '', srcName: st.opt.srcName || '', notify: st.opt.notify !== false };
    });
    if (!list.length) return 0;
    await fs.setDoc(fs.doc(db, 'settings', 'ship_holds'), { holds: upd, carry: carryDel, updatedAt: now.toISOString() }, { merge: true });
    return list.length;
  }
  // 保留を解除（欠品の保留も解除できる。出荷通知CSVを使う注文だけ carry に入れる）
  async function release(k) {
    const rec = st.holds[k]; if (!rec) return;
    const { fs, db } = st.m, now = new Date();
    const upd = { holds: { [k]: fs.deleteField() }, updatedAt: now.toISOString() };
    if (rec.notify !== false) upd.carry = { [k]: { orderNo: rec.orderNo || k, at: now.toISOString(), by: (st.user && st.user.email) || '', date: rec.date || todayStr() } };
    await fs.setDoc(fs.doc(db, 'settings', 'ship_holds'), upd, { merge: true });
  }

  const kindLabel = h => h.kind === 'manual' ? '出荷保留' : '欠品で保留';
  const recLine = h => [h.reason ? '理由：' + h.reason : '', h.missing && h.missing.length ? '足りない：' + h.missing.map(m => (m.name || m.code) + ' ' + m.got + '/' + m.need).join('、') : '',
    when(h.at) + ' ' + (h.by || '') + (h.srcName ? '（' + h.srcName + '）' : '')].filter(Boolean).join('　');

  function relBtn(k) { return '<button type="button" data-shrel="' + esc(k) + '" class="shrink-0 text-xs font-semibold bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-1.5 rounded-lg">解除</button>'; }
  async function onRelease(k) {
    const h = st.holds[k]; if (!h) return;
    if (!confirm((h.orderNo || k) + ' の「' + kindLabel(h) + '」を解除しますか？\n解除すると梱包くんで梱包できるようになります。')) return;
    try { await release(k); } catch (e) { alert('解除できませんでした：' + e.message); }
  }

  // ---------- 画面 ----------
  function buildPanel() {
    const el = st.opt.panel; if (!el || el.dataset.shBuilt) return;
    el.dataset.shBuilt = '1';
    el.innerHTML =
      '<details class="bg-white rounded-xl shadow-sm border border-amber-300">' +
        '<summary class="px-6 py-3 cursor-pointer font-semibold text-slate-800 select-none">⏸ 出荷保留（OrderIDで止める） <span data-sh="count" class="ml-2 text-xs font-bold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full"></span></summary>' +
        '<div class="px-6 pb-5 pt-1 space-y-3">' +
          '<div data-sh="login" class="hidden text-sm text-slate-600">保留の設定には、社内のGoogleアカウントでのログインが必要です（梱包くんと同じ）。 ' +
            '<button type="button" data-sh="loginBtn" class="ml-1 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold">Googleでログイン</button></div>' +
          '<div data-sh="form" class="hidden space-y-2">' +
            '<div class="grid gap-2 md:grid-cols-3">' +
              '<textarea data-sh="nos" rows="2" class="md:col-span-2 w-full font-mono text-sm border rounded-lg p-2 bg-slate-50" placeholder="OrderID（改行・スペース区切りで複数OK）&#10;例：261130MPCMG96F"></textarea>' +
              '<div class="space-y-2"><input data-sh="reason" type="text" class="w-full text-sm border rounded-lg px-2 py-1.5" placeholder="理由（任意）例：お客様から住所変更の連絡">' +
              '<button type="button" data-sh="holdBtn" class="w-full bg-amber-500 hover:bg-amber-600 text-white px-3 py-2 rounded-lg font-semibold text-sm">⏸ 出荷保留にする</button></div>' +
            '</div>' +
            '<p class="text-xs text-slate-500">保留にした注文は、梱包くんで検品書のQRを読んだときに赤く止まります（解除するまで梱包OKになりません）。コックピットからも設定・解除できます。</p>' +
          '</div>' +
          '<div data-sh="err" class="hidden text-sm text-red-600"></div>' +
          '<div data-sh="list" class="space-y-1"></div>' +
        '</div>' +
      '</details>';
    const q = n => el.querySelector('[data-sh="' + n + '"]');
    q('loginBtn').onclick = login;
    q('holdBtn').onclick = async () => {
      const nos = q('nos').value.split(/[\s,、，]+/).filter(Boolean);
      if (!nos.length) { alert('OrderIDを入れてください'); return; }
      if (!confirm(nos.length + '件を出荷保留にしますか？\n' + nos.slice(0, 10).join('\n') + (nos.length > 10 ? '\n…' : ''))) return;
      const b = q('holdBtn'); b.disabled = true;
      try { const n = await hold(nos, q('reason').value); q('nos').value = ''; q('reason').value = ''; b.textContent = '✓ ' + n + '件を保留にしました'; setTimeout(() => { b.textContent = '⏸ 出荷保留にする'; }, 2000); }
      catch (e) { alert('保留にできませんでした：' + e.message); }
      finally { b.disabled = false; }
    };
    el.addEventListener('click', e => { const b = e.target.closest('[data-shrel]'); if (b) onRelease(b.dataset.shrel); });
  }

  function render() {
    buildPanel();
    const el = st.opt.panel;
    const keys = Object.keys(st.holds).sort((a, b) => String(st.holds[b].at || '').localeCompare(String(st.holds[a].at || '')));
    if (el) {
      const q = n => el.querySelector('[data-sh="' + n + '"]');
      q('login').classList.toggle('hidden', !!st.user || !st.m);
      q('form').classList.toggle('hidden', !st.user);
      q('err').classList.toggle('hidden', !st.err); q('err').textContent = st.err;
      q('count').textContent = st.ready ? '保留中 ' + keys.length + '件' : '';
      q('list').innerHTML = !st.user ? '' : !st.ready ? '<div class="text-xs text-slate-400">読み込み中…</div>' : !keys.length ? '<div class="text-xs text-slate-400">保留中の注文はありません</div>' :
        '<div class="text-xs font-bold text-slate-500 pt-1">保留中の注文（全アプリ共通）</div>' + keys.map(k => { const h = st.holds[k];
          return '<div class="flex items-center gap-2 border border-slate-200 rounded-lg px-3 py-1.5"><div class="min-w-0 flex-grow">' +
            '<span class="font-mono font-bold text-sm">' + esc(h.orderNo || k) + '</span> <span class="text-[11px] font-bold px-1.5 py-0.5 rounded ' + (h.kind === 'manual' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800') + '">' + kindLabel(h) + '</span>' +
            '<div class="text-[11px] text-slate-500 truncate">' + esc(recLine(h)) + '</div></div>' + relBtn(k) + '</div>'; }).join('');
    }
    renderBanner();
  }
  function renderBanner() {
    const b = st.opt.banner; if (!b) return;
    const hit = [...new Set(st.orders)].map(o => [o, st.holds[keyOf(o)]]).filter(x => x[1]);
    if (!hit.length) { b.innerHTML = ''; b.classList.add('hidden'); return; }
    b.classList.remove('hidden');
    b.innerHTML = '<div class="bg-red-50 border-2 border-red-500 rounded-xl p-4 space-y-2">' +
      '<div class="font-bold text-red-700">⏸ このパッキングリストに出荷保留の注文が ' + hit.length + '件あります（梱包しないでください）</div>' +
      '<div class="text-xs text-red-700">検品書には「出荷保留」と印刷されます。梱包くんでも止まります。</div>' +
      hit.map(([o, h]) => '<div class="flex items-center gap-2 bg-white rounded-lg px-3 py-1.5"><div class="min-w-0 flex-grow"><span class="font-mono font-bold">' + esc(o) + '</span> <span class="text-[11px] font-bold text-red-700">' + kindLabel(h) + '</span>' +
        '<div class="text-[11px] text-slate-500 truncate">' + esc(recLine(h)) + '</div></div>' + relBtn(keyOf(o)) + '</div>').join('') + '</div>';
    if (!b.dataset.shBound) { b.dataset.shBound = '1'; b.addEventListener('click', e => { const x = e.target.closest('[data-shrel]'); if (x) onRelease(x.dataset.shrel); }); }
  }

  global.ShipHold = {
    mount(opt) { st.opt = Object.assign({}, opt || {}); render(); boot(); },
    setOrders(list) { st.orders = (list || []).map(v => String(v || '').trim()).filter(Boolean); renderBanner(); },
    isHeld(sn) { return st.holds[keyOf(sn)] || null; },
    slipHtml(sn) {
      const h = st.holds[keyOf(sn)]; if (!h) return '';
      return '<div style="border:3px solid #000;background:#000;color:#fff;text-align:center;font-weight:800;font-size:18px;padding:4px;margin-bottom:6px;-webkit-print-color-adjust:exact;print-color-adjust:exact">⏸ 出荷保留　梱包しない' +
        (h.reason ? '<div style="font-size:11px;font-weight:700">' + esc(h.reason) + '</div>' : '') + '</div>';
    },
    onChange(f) { if (typeof f === 'function') st.cbs.push(f); },
    hold, release, keyOf, VERSION: 2
  };
})(window);
