/* =============================================================
   商品マスタ（product_masters）の読み取りを減らす部品（まとまるくん用）
   ・全件をこの端末（IndexedDB）に保存しておき、読むたびに「前回のあとに変わった分」だけをFirestoreから足す
   ・呼ぶたびに必ずFirestoreへ確かめるので、保存した古いデータだけで動くことはない
   ・全件を読み直すのは：初めて／前の全件から7日たった／件数が合わない（削除など）／読み直しボタン／変更分を読めなかったとき
   ・変わった分は updatedAt で見つける。商品マスタに書き込むときは、必ず updatedAt を入れること
   ============================================================= */
(function (global) {
  'use strict';
  const FULL_MS = 7 * 24 * 60 * 60 * 1000;
  const OVERLAP_MS = 10 * 60 * 1000;   // パソコンの時計のずれを見込んで、少し前から読む
  const FUTURE_MS = 60 * 1000;

  function idb(mode, run) {
    return new Promise((resolve, reject) => {
      const open = global.indexedDB.open('matomaru_master', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const d = open.result, tx = d.transaction('kv', mode), req = run(tx.objectStore('kv'));
        tx.oncomplete = () => { d.close(); resolve(req.result); };
        tx.onabort = tx.onerror = () => { d.close(); reject(tx.error); };
      };
    });
  }
  const idbStore = {
    get: () => idb('readonly', s => s.get('master')),
    set: v => idb('readwrite', s => s.put(v, 'master'))
  };

  // Firestoreの日時は端末に保存できない形なので、ふつうの日時に直す
  function plain(v) {
    if (v && typeof v.toDate === 'function') return v.toDate();
    if (Array.isArray(v)) return v.map(plain);
    if (v && typeof v === 'object' && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
    return v;
  }
  const copy = v => {
    if (Array.isArray(v)) return v.map(copy);
    if (v && typeof v === 'object' && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
    return v;
  };

  // readAll() → [[id, data]]　readSince(date) → [[id, data]]　count() → 件数
  function create({ readAll, readSince, count, store = idbStore, now = () => Date.now() }) {
    let mem = null, chain = Promise.resolve();
    const save = () => Promise.resolve().then(() => store.set({ docs: [...mem.docs], syncedAt: mem.syncedAt, fullAt: mem.fullAt }))
      .catch(e => console.warn('商品マスタを端末に保存できませんでした', e));
    async function full() {
      const at = now(), rows = await readAll();
      mem = { docs: new Map(rows.map(([id, d]) => [id, plain(d)])), syncedAt: at, fullAt: at };
      await save();
    }
    async function run(force) {
      if (!mem && !force) {
        try { const c = await store.get(); if (c && Array.isArray(c.docs) && c.docs.length) mem = { ...c, docs: new Map(c.docs) }; }
        catch (e) { console.warn('端末に保存した商品マスタを読めませんでした', e); }
      }
      const at = now();
      const usable = mem && !force && at - mem.fullAt < FULL_MS && mem.syncedAt <= at + FUTURE_MS;
      if (!usable) { await full(); return; }
      try {
        const rows = await readSince(new Date(mem.syncedAt - OVERLAP_MS));
        rows.forEach(([id, d]) => mem.docs.set(id, plain(d)));
        if (await count() !== mem.docs.size) { await full(); return; }
        mem.syncedAt = at;
        await save();
      } catch (e) {
        console.warn('商品マスタの変更分を読めなかったため、全件を読み直します', e);
        await full();
      }
    }
    return {
      // 商品マスタ（SKU → マスタ）。呼び出し側で中身を書き換えても、保存した分には影響しない
      load(force) {
        const p = chain.then(() => run(force)).then(() => new Map([...mem.docs].map(([id, d]) => [id, copy(d)])));
        chain = p.catch(() => {});
        return p;
      },
      // このアプリで削除した商品を、手元の分からも消す（件数が合わなくなって全件を読み直すのを防ぐ）
      forget(id) { chain = chain.then(() => { if (mem) mem.docs.delete(id); }); }
    };
  }
  global.MasterCache = { create };
})(typeof window !== 'undefined' ? window : globalThis);
