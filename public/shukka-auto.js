/* =============================================================
   出荷件数の自動加算（共通部品）shukka-auto.js
   日次報告チェックリスト（checklist.html）の出荷件数へ自動で足す。

   保存先：shukka_records/{日付} の _meta.auto.{データID}
           （チェックリストで足す先を選んだサービスは「手入力＋自動」の合計になる）
           shukka_auto_ids/{データID}__{日付}（addOrders で貯める注文番号）
           settings/shukka_auto_sources（チェックリストの選択肢に出す名前）

   使い方（新しい書き方のFirebase：まとまるくん・梱包くん・ラザダくん・分割くん など）
     <script src="shukka-auto.js"></script>   ← モジュールより前に読む
     const shukkaAuto = ShukkaAuto.create({
       getDb: () => db,
       fsUrl: 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js'   // ページと同じバージョン
     });
   使い方（古い書き方のFirebase compat：USくん）
     const shukkaAuto = ShukkaAuto.create({ compatDb: db, by: 'USyoshida' });

   できること
     setCounts([{ date, src, name, n }])   その日の件数をそのまま入れる
     addOrders(src, name, date, ids)       注文番号を貯めて、重複を除いた数を入れる
     describe(res)                         結果を1行の文にする
   ============================================================= */
(function (global) {
  'use strict';

  const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
  const num = v => { if (v === '' || v == null) return ''; const n = parseInt(v, 10); return isNaN(n) ? '' : n; };
  const hashId = str => { let h = 5381; for (const ch of str) h = ((h << 5) + h + ch.codePointAt(0)) >>> 0; return 'n_' + h.toString(36); };

  // チェックリストのサービス一覧（settings/shukka_services）を読む
  function services(d) {
    const items = Array.isArray(d && d.items) ? d.items.filter(x => x && x.id && typeof x.name === 'string') : null;
    const names = Array.isArray(d && d.services) ? d.services.filter(x => typeof x === 'string' && x.trim()) : null;
    if (items && (!names || items.map(x => x.name).join('\u0000') === names.join('\u0000'))) return items.map(x => ({ id: x.id, name: x.name, auto: x.auto || '' }));
    if (!names || !names.length) return items ? items.map(x => ({ id: x.id, name: x.name, auto: x.auto || '' })) : [];
    const used = new Set();
    return names.map(name => {
      const hit = items && items.find(x => x.name === name && !used.has(x.id));
      const id = hit ? hit.id : hashId(name);
      used.add(id); return { id, name, auto: hit ? (hit.auto || '') : '' };
    });
  }
  // データID → 足す先のサービスID
  function autoMap(d, svs) {
    const ids = new Set(svs.map(x => x.id)), m = {};
    if (d && d.autoMap && typeof d.autoMap === 'object') { Object.keys(d.autoMap).forEach(c => { if (ids.has(d.autoMap[c])) m[c] = d.autoMap[c]; }); return m; }
    svs.forEach(x => { if (x.auto) m[x.auto] = x.id; }); // 旧形式
    return m;
  }
  function rebuild(d, svs, map, auto, by) {
    const meta = d._meta || {};
    const top = {}, counts = {}, names = {}, man = {};
    svs.forEach(s => {
      let v;
      if (meta.manual && Object.prototype.hasOwnProperty.call(meta.manual, s.id)) v = meta.manual[s.id];
      else if (meta.counts) v = meta.counts[s.id]; // 旧形式：保存済みの件数はすべて手入力
      else v = d[s.name];
      const mv = num(v);
      const a = Object.keys(auto).reduce((t, c) => t + (map[c] === s.id ? (parseInt(auto[c], 10) || 0) : 0), 0);
      names[s.id] = s.name; man[s.id] = mv;
      if (mv === '' && !a) { top[s.name] = ''; return; }
      counts[s.id] = (mv === '' ? 0 : mv) + a; top[s.name] = counts[s.id];
    });
    return Object.assign(top, { _meta: { counts, manual: man, auto, names, updatedAt: new Date().toISOString(), updatedBy: 'auto:' + by } });
  }

  // ---- Firestoreの書き方の違いを吸収する ----
  function modularBackend(getDb, fsUrl) {
    let F = null;
    const fs = async () => F || (F = await import(fsUrl));   // ページと同じFirestoreを使う
    const wrap = s => ({ exists: s.exists(), data: s.exists() ? s.data() : {} });
    return {
      ref: async (col, id) => (await fs()).doc(getDb(), col, id),
      get: async ref => wrap(await (await fs()).getDoc(ref)),
      set: async (ref, data, merge) => (await fs()).setDoc(ref, data, merge ? { merge: true } : {}),
      union: async vals => (await fs()).arrayUnion(...vals),
      tx: async fn => { const f = await fs(); return f.runTransaction(getDb(), t => fn({ get: async r => wrap(await t.get(r)), set: (r, d, m) => t.set(r, d, m ? { merge: true } : {}) })); }
    };
  }
  function compatBackend(db) {
    const wrap = s => ({ exists: s.exists, data: s.exists ? s.data() : {} });
    return {
      ref: async (col, id) => db.collection(col).doc(id),
      get: async ref => wrap(await ref.get()),
      set: async (ref, data, merge) => ref.set(data, merge ? { merge: true } : {}),
      union: async vals => global.firebase.firestore.FieldValue.arrayUnion(...vals),
      tx: async fn => db.runTransaction(t => fn({ get: async r => wrap(await t.get(r)), set: (r, d, m) => t.set(r, d, m ? { merge: true } : {}) }))
    };
  }

  function create(opt) {
    opt = opt || {};
    const B = opt.compatDb ? compatBackend(opt.compatDb) : modularBackend(opt.getDb, opt.fsUrl);
    const by = opt.by || (global.location ? global.location.pathname.split('/').pop() : '');

    // entries: [{ date:'YYYY-MM-DD', src:'データID', name:'表示名', n:件数 }]
    // 戻り値: [{ date, src, n, to:'足しているサービス名' または '' }]
    async function setCounts(entries) {
      entries = (entries || []).filter(e => e && isDate(e.date) && e.src);
      if (!entries.length) return [];
      const reg = {};
      entries.forEach(e => { reg[e.src] = { name: e.name || e.src, updatedAt: new Date().toISOString() }; });
      await B.set(await B.ref('settings', 'shukka_auto_sources'), reg, true);
      const sv = await B.get(await B.ref('settings', 'shukka_services'));
      const svData = sv.exists ? sv.data : null;
      const svs = services(svData), map = autoMap(svData, svs);
      const byDate = {};
      entries.forEach(e => { (byDate[e.date] = byDate[e.date] || {})[e.src] = Math.max(0, parseInt(e.n, 10) || 0); });
      const out = [];
      for (const date of Object.keys(byDate).sort()) {
        const ref = await B.ref('shukka_records', date);
        await B.tx(async tx => {
          const snap = await tx.get(ref);
          const d = snap.exists ? snap.data : {};
          const auto = Object.assign({}, (d._meta && d._meta.auto) || {}, byDate[date]);
          if (svs.length && Object.keys(auto).some(c => map[c])) tx.set(ref, rebuild(d, svs, map, auto, by));
          else tx.set(ref, { _meta: { auto: byDate[date] } }, true); // まだ足す先が決まっていない
        });
        Object.keys(byDate[date]).forEach(src => {
          const s = svs.find(x => x.id === map[src]);
          out.push({ date, src, n: byDate[date][src], to: s ? s.name : '' });
        });
      }
      return out;
    }

    // その日に出荷した注文番号を貯める（同じ番号は1件）。何度呼んでも二重には数えない
    async function addOrders(src, name, date, ids) {
      ids = [...new Set((ids || []).map(x => String(x || '').trim()).filter(Boolean))];
      if (!isDate(date) || !src || !ids.length) return [];
      const ref = await B.ref('shukka_auto_ids', src + '__' + date);
      for (let i = 0; i < ids.length; i += 500) {
        await B.set(ref, { src, date, ids: await B.union(ids.slice(i, i + 500)), updatedAt: new Date().toISOString() }, true);
      }
      const snap = await B.get(ref);
      const n = ((snap.exists && snap.data.ids) || []).length;
      return setCounts([{ date, src, name, n }]);
    }

    return { setCounts, addOrders, describe, isDate };
  }

  const md = d => { const m = String(d).match(/^\d{4}-(\d{2})-(\d{2})$/); return m ? Number(m[1]) + '/' + Number(m[2]) : d; };
  // 結果を1行の文にする（画面に出す用）
  function describe(res) {
    if (!res || !res.length) return '';
    const unmapped = res.some(r => !r.to);
    return 'チェックリストの出荷件数：' + res.map(r => md(r.date) + ' ' + r.n + '件' + (r.to ? '（「' + r.to + '」に加算）' : '')).join('、')
      + (unmapped ? '\n※チェックリストの「サービスを編集」→「自動で足す出荷件数」で、足す先のサービスを選ぶと合計に入ります' : '');
  }

  global.ShukkaAuto = { create, describe, services, autoMap, rebuild, isDate, VERSION: 1 };
})(window);
