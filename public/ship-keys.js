/* =============================================================
   送り状の照合キー（共通部品）ship-keys.js
   共有の発行済みデータ（shipments/{yamato|sagawa}_{伝票番号}）の keys の作り方と、
   受注番号の比べ方をそろえる。コックピットのサーバー（shipKeys）と同じ作り方。

   使っているアプリ：まとまるくん・USくん（keys を作る）、梱包くん（照合する）、依頼くん（キャンセル）
     <script src="ship-keys.js"></script>   ← モジュールより前に読む

   ShipKeys.norm(v)           番号をそろえる（全角→半角・空白とハイフンを消す・大文字）
   ShipKeys.normName(v)       お届け先名をそろえる（空白・「様」などを消す）
   ShipKeys.nosFromTexts([…]) 品名などの「(No.12,13)」から配送管理シートのNo.を取り出す
   ShipKeys.keys(r)           送り状1件の検索キー（30個まで）
   ShipKeys.segOrderNo(t)     品名・記事の欄から受注番号を取り出す（「No:受注番号」など）
   ShipKeys.orderKey(v)       梱包くんで受注番号を比べるときの形（先頭の No: も外す）
   ShipKeys.cancelKey(v)      キャンセル済み一覧（settings/ship_cancels）のキーの形
   ============================================================= */
(function (global) {
  'use strict';
  const norm = s => String(s ?? '').normalize('NFKC').replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[\s\u3000\uFEFF\-‐－−ー―]+/g, '').toUpperCase();
  const normName = s => String(s ?? '').normalize('NFKC').replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[\s\u3000\uFEFF]+/g, '').replace(/(様|殿|御中)$/u, '').toUpperCase();

  // 佐川の品名2には、受注番号ごとに固定の16桁数字を使う。
  // 同じ受注番号なら同じ数字になり、発行済みCSVから受注データへ追跡番号を紐づけられる。
  function sagawaManagementNo(orderNo) {
    const s = orderKey(orderNo);
    if (!s) return '';
    let h1 = 0xdeadbeef ^ s.length, h2 = 0x41c6ce57 ^ s.length;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const hex = ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') +
      Math.imul(h1 ^ s.length, 0x45d9f3b).toString(16).padStart(8, '0') +
      Math.imul(h2 ^ s.length, 0x45d9f3b).toString(16).padStart(8, '0')).replace(/-/g, '0');
    const n = BigInt('0x' + hex) % 10000000000000000n;
    return n.toString().padStart(16, '0');
  }

  function nosFromTexts(texts) {
    const out = [];
    (texts || []).forEach(t => { const m = String(t || '').match(/No\.?\s*([\d,，、\s]+)\)/i); if (m) m[1].split(/[,，、\s]+/).map(Number).filter(Boolean).forEach(n => { if (!out.includes(n)) out.push(n); }); });
    return out.slice(0, 30);
  }

  function keys(r) {
    const ks = new Set(), add = k => { k = String(k || ''); if (k.length >= 4 && k.length <= 60) ks.add(k); };
    add(norm(r.tracking)); add(norm(r.orderNo)); add(norm(r.managementNo)); add(norm(r.fixedNo)); add(norm(r.customerManagementNo)); add(normName(r.name));
    if (r.carrier === 'sagawa') return Array.from(ks).slice(0, 30);
    // 欄まるごとが受注番号のもの（主にヤマトの記事）を先に入れる（30個までで切れないように）
    (r.texts || []).forEach(t => { const s = String(t || '').trim(); const m = s.match(/^No[:：]\s*(\S.{0,60})$/i); if (m) add(norm(m[1])); else if (/^(No\.?\s*)?[0-9A-Za-z][0-9A-Za-z\-]{5,}$/i.test(s)) add(norm(s.replace(/^No[:：.]?\s*/i, ''))); });
    (r.texts || []).forEach(t => {
      const s = String(t || ''), m = s.match(/No\.?\s*([\d,，、\s]+)/i);
      if (m) m[1].split(/[,，、\s]+/).filter(Boolean).forEach(n => add(String(Number(n))));
      (s.match(/[A-Za-z0-9Ａ-Ｚａ-ｚ０-９][A-Za-z0-9Ａ-Ｚａ-ｚ０-９\-‐－_]{4,}/g) || []).forEach(x => add(norm(x)));
    });
    (r.nos || []).forEach(n => add(String(n)));
    return Array.from(ks).slice(0, 30);
  }

  // 品名・記事の欄から受注番号を取り出す：「No:受注番号」は短くても記号（#など）があってもそのまま（例：No:#1163）。それ以外は欄まるごとが番号のときだけ
  function segOrderNo(t) {
    t = String(t).trim();
    const m = t.match(/^No[:：]\s*(\S.{0,60})$/i); if (m) return m[1].trim();
    return /^(No\.?\s*)?[0-9A-Za-z][0-9A-Za-z\-]{5,}$/i.test(t) ? t : '';
  }
  const orderKey = v => String(v || '')
    .normalize('NFKC')
    .replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/^No[:：.]?\s*/i, '')
    .replace(/[\s　\-_\-_‐－−ー―]/g, '')
    .toUpperCase();
  // 完全一致、または比較する文字列のどちらかが10文字以上あるときだけ前方一致
  const orderMatch = (a, b) => {
    const x = orderKey(a), y = orderKey(b);
    if (!x || !y) return false;
    if (x === y) return true;
    if (Math.max(x.length, y.length) < 10) return false;
    return x.startsWith(y) || y.startsWith(x);
  };
  const cancelKey = v => String(v || '').normalize('NFKC').replace(/[\s　\-‐－−ー―]/g, '').toUpperCase();
  const normalizeText = v => String(v ?? '').normalize('NFKC').replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[\s\u3000\uFEFF]+/g, '').toUpperCase();
  const normalizeName = v => normalizeText(v).replace(/(様|殿|御中)$/u, '');
  const normalizePhone = v => normalizeText(v).replace(/[^0-9]/g, '');
  const normalizePostal = v => normalizeText(v).replace(/[^0-9]/g, '');
  const phoneMatch = (a, b) => {
    const x = normalizePhone(a), y = normalizePhone(b);
    if (!x || !y) return false;
    return x === y || x.startsWith('0') && x.slice(1) === y || y.startsWith('0') && y.slice(1) === x;
  };
  function resolveSagawaOrder(candidates, orderId, recipient) {
    const want = normalizeText(orderId);
    if (!want) return [];
    const managementNo = sagawaManagementNo(orderId);
    const idFields = c => [c.orderId, c.procOrderId, c.customerOrderId, c.受注ID, c.customerManagementNo, c.managementNo, c.fixedNo, c.orderNo, managementNo]
      .map(normalizeText).filter(Boolean);
    let hits = (candidates || []).filter(c => c.carrier === 'sagawa' && idFields(c).includes(want));
    if (hits.length) return hits;

    hits = (candidates || []).filter(c => c.carrier === 'sagawa' && idFields(c).some(v => v === want));
    if (!hits.length) {
      hits = (candidates || []).filter(c => c.carrier === 'sagawa').filter(c => idFields(c).some(v => {
        if (Math.max(v.length, want.length) < 10) return false;
        return v.startsWith(want) || want.startsWith(v);
      }));
    }
    if (hits.length > 1) {
      const name = normalizeName(recipient && recipient.name);
      const tel = normalizePhone(recipient && recipient.tel);
      const postal = normalizePostal(recipient && recipient.postal);
      const narrowed = hits.filter(c =>
        (name && normalizeName(c.name) === name) ||
        (tel && phoneMatch(c.tel, tel)) ||
        (postal && normalizePostal(c.zip) === postal)
      );
      if (narrowed.length) hits = narrowed;
    }
    return hits;
  }

  global.ShipKeys = { norm, normName, nosFromTexts, keys, segOrderNo, sagawaManagementNo, orderKey, orderMatch, cancelKey,
    normalizeText, normalizeName, normalizePhone, normalizePostal, phoneMatch, resolveSagawaOrder, VERSION: 5 };
})(window);
