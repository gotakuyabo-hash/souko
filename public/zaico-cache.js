/* =============================================================
   zaicoの在庫の写し（共通部品）zaico-cache.js
   まとまるくん（Functions）が作る zaico_inventory_cache の組み立て方をそろえる。

   Firestoreの形
     zaico_inventory_cache/current          … { v:版, parts:分けた数, at }
     zaico_inventory_cache/current/parts/*  … { v, i:順番, s:JSONの一部 }
     zaico_inventory_cache/current/patches/{在庫ID} … { at, item（消したときは無し） }

   Firestoreの読み方はアプリごとに違う（新しい書き方・compat）ので、読んだ中身を渡して使う。
     <script src="zaico-cache.js"></script>
     const base = ZaicoCache.join(meta, partsSnap.docs.map(d => d.data()));   // 書き込み途中なら null
     const list = ZaicoCache.applyPatches(base, patchesMap, meta);           // 写しのあとの変更を足す
     const img  = ZaicoCache.imageOf(item);                                   // 商品画像のURL（なければ ''）

   使っているアプリ：まとまるくん・USくん・梱包くん・分割くん吉原
   ============================================================= */
(function (global) {
  'use strict';
  // 分けて保存した JSON をつなげて配列にする。足りない（書き込みの途中）ときは null
  function join(meta, parts) {
    if (!meta) return null;
    const ps = (parts || []).filter(p => p && p.v === meta.v).sort((a, b) => a.i - b.i);
    if (ps.length !== meta.parts) return null;
    return JSON.parse(ps.map(p => p.s).join(''));
  }
  // 写しのあとに入った変更（patches）を合わせる。写しより古い変更は使わない
  function applyPatches(base, patches, meta) {
    const map = new Map((base || []).map(x => [String(x.id), x]));
    (patches || new Map()).forEach((p, id) => {
      if (!(Number(p.at) > Number(meta && meta.v))) return;
      if (p.item) map.set(id, p.item); else map.delete(id);
    });
    return [...map.values()];
  }
  function imageOf(x) {
    const u = (x && x.item_image && x.item_image.url) || (x && (x.imageUrl || x.image_url || x.img)) || '';
    return typeof u === 'string' ? u : '';
  }
  function quantityOf(x) {
    if (!x || typeof x !== 'object') return null;
    const raw = x.quantity ?? x.qty ?? x.stock ?? x.logical_quantity ?? x.available_quantity ?? x.count;
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  global.ZaicoCache = { join, applyPatches, imageOf, quantityOf, VERSION: 2 };
})(window);
