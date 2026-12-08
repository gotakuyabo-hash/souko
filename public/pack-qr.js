/* =============================================================
   梱包くん（pack.html）の検品書QR（共通部品）pack-qr.js
   QRの中身（URLの # のあと）の決まりを1か所にまとめる。

   ■ 注文の検品書（まとまるくん・cloudfanding・依頼くん・ラザダくん・分割くん）
     o=受注番号
     l=送り状番号
     i=コード*数量,コード*数量,…
         ?コード:商品名*数量 … マスタにあるがバーコードなし（目で確認）
         !コード:商品名*数量 … マスタ未登録（目で確認）
         !~番号*数量         … コードなし。商品名は t= の同じ順番に入れる
     t=商品名,商品名,…      … i= と同じ順番の商品名（u= がないときだけ。依頼くん・ラザダくん）
     m=資材名（複数は +）   k=SKU,SKU（資材を直すとき用）
     c=出荷件数のデータID   cn=その表示名（まとまるくんで数えない注文だけ）
     s=元の在庫（作った側のメモ）
     l=送り状番号    … Shopeeのラベルなど、shipments にない送り状の照合に使う（分割くん）
     p=出庫予約の番号    … 依頼くんの保管在庫の検品書。梱包OKで、その予約どおりに保管在庫を出庫する
                           （予約の中身は Firestore の settings/hokan_pack の plans.{番号}）
   ■ 配送管理アプリ（USくん）の検品書
     u=お客様ID  n=No.,No.,…  t=倉庫追跡番号

   使い方
     <script src="pack-qr.js"></script>
     PackQr.parse(location.hash)          → { order, orderSn, trackingNumber, items, us, nos, trk, mat, skus, cnt, cntName, src, lbl }
     PackQr.sheetHash(sheet, PACK_URL)    → 依頼くん・ラザダくんの検品シート1件分の中身
     PackQr.printSheets(sheets, 見出し, PACK_URL)   → A4の検品シートを印刷
   ============================================================= */
(function (global) {
  'use strict';
  function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }
  function normalizeId(v) {
    return String(v == null ? '' : v)
      .replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .replace(/\u3000/g, ' ')
      .trim();
  }

  function parse(hash) {
    const h = String(hash || '').replace(/^#/, '');
    const out = { order: '', orderSn: '', trackingNumber: '', items: [], us: '', nos: [], trk: '', mat: '', skus: [], cnt: '', cntName: '', src: '', plan: '', lbl: '' };
    let names = null;
    h.split('&').forEach(part => {
      const eq = part.indexOf('=');
      if (eq < 0) return;
      const k = part.slice(0, eq), v = part.slice(eq + 1);
      if (k === 'o') { out.order = safeDecode(v); out.orderSn = normalizeId(out.order); }
      if (k === 'p') out.plan = safeDecode(v).trim().replace(/[^\w\-]/g, '').slice(0, 60);   // 保管在庫の出庫予約（梱包OKで出庫）
      if (k === 'u') out.us = safeDecode(v);
      if (k === 'l') { out.lbl = safeDecode(v).trim().slice(0, 60); out.trackingNumber = normalizeId(out.lbl).slice(0, 60); }   // 送り状番号（Shopeeのラベルの追跡番号など）
      if (k === 's') out.src = safeDecode(v).trim();   // 作った側（medi＝分割くん Medicarry：名前・画像は medicarry_products_master から）
      if (k === 'n') out.nos = [...new Set(v.split(',').map(Number).filter(Boolean))];
      if (k === 't') { out.trk = safeDecode(v); names = v.split(',').map(safeDecode); }
      if (k === 'k') out.skus = [...new Set(v.split(',').map(safeDecode).map(x => x.trim()).filter(Boolean))].slice(0, 30);   // この注文のSKU（資材を直すとき用）
      if (k === 'm') out.mat = safeDecode(v).trim().slice(0, 60);   // 指定資材（複数は「+」区切り）
      if (k === 'c') out.cnt = safeDecode(v).trim().replace(/[^\w\-]/g, '').slice(0, 60);   // 出荷件数に自動で足すデータID
      if (k === 'cn') out.cntName = safeDecode(v).trim().slice(0, 60);   // そのデータの表示名
      if (k === 'i') v.split(',').filter(Boolean).forEach(t => {
        const star = t.lastIndexOf('*');
        let code = star >= 0 ? t.slice(0, star) : t;
        const qty = star >= 0 ? (parseInt(t.slice(star + 1), 10) || 1) : 1;
        const kind = code.startsWith('?') ? 'nobc' : code.startsWith('!') ? 'unreg' : '';
        let name = '';
        if (kind) {
          code = code.slice(1);
          const c = code.indexOf(':');
          if (c >= 0) { name = safeDecode(code.slice(c + 1)); code = code.slice(0, c); }
        }
        out.items.push({ code: safeDecode(code), name, qty, kind, unknown: !!kind, scanned: 0 });
      });
    });
    // u= がない検品書の t= は、商品名の一覧（依頼くん・ラザダくん）。追跡番号ではない
    if (!out.us) {
      out.trk = '';
      if (names) out.items.forEach((x, i) => { if (!x.name && names[i]) x.name = names[i]; });
    }
    return out;
  }

  const PACK_NAME_MAX = 20;   // QRに入れる商品名の文字数（長いとQRの模様が細かくなるため）
  function sheetHash(s, PACK_URL){
    const enc = v => encodeURIComponent(String(v == null ? '' : v));
    const orderSn = normalizeId(s.orderSn != null ? s.orderSn : s.orderId);
    const trackingNumber = normalizeId(s.trackingNumber != null ? s.trackingNumber : (s.tracking != null ? s.tracking : s.lbl));
    const build = n => 'o=' + enc(orderSn) + (trackingNumber ? '&l=' + enc(trackingNumber) : '') + '&s=' + enc(s.src) + (s.plan ? '&p=' + enc(s.plan) : '') +
      '&i=' + s.items.map((x, k) => (x.unknown ? '!~' + (k + 1) : enc(x.code)) + '*' + x.qty).join(',') +
      (n ? '&t=' + s.items.map(x => enc([...String(x.name || '').replace(/\s+/g, ' ').trim()].slice(0, n).join(''))).join(',') : '');
    // 長くなりすぎたら商品名を短く → それでも長ければ商品名なし（検品シートの一覧で確認）
    for (const n of [PACK_NAME_MAX, 12, 6]){ const h = build(n); if ((PACK_URL + '#' + h).length <= 900) return h; }
    return build(0);
  }

  // Shopeeのラベルは、国によって内容が違う。
  // TWNはOrderID、ほかの国はSPXで始まる追跡番号。
  // 検品QRにはo=（OrderID）とl=（追跡番号）が別に入るため、どちらでも照合できる。
  function shopeeLoose(v) {
    return String(v ?? '').normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '');
  }
  function normalizeShopeeLabel(v) {
    const s = String(v ?? '').normalize('NFKC').toUpperCase().trim();
    const spx = s.match(/SPX[A-Z0-9-]+/);
    if (spx) return spx[0];
    const order = shopeeOrderCandidates(s)[0];
    return order || s;
  }
  function isShopeeTracking(v) {
    return /^SPX[A-Z0-9-]*$/i.test(shopeeLoose(v));
  }
  function isShopeeOrder(v) {
    const s = shopeeLoose(v);
    return /^\d{6}(?=[0-9A-Z]*[A-Z])[0-9A-Z]{8}$/.test(s);
  }
  function shopeeOrderCandidates(v) {
    const s = String(v ?? '').normalize('NFKC').toUpperCase();
    const found = new Set();
    for (const m of s.matchAll(/[0-9]{6}[0-9A-Z]{8}/g)) {
      if (isShopeeOrder(m[0])) found.add(shopeeLoose(m[0]));
    }
    return [...found];
  }
  function shopeeLabelMatch(order, label, raw) {
    const k = shopeeLoose(raw), ord = shopeeLoose(order), mine = shopeeLoose(label);
    if (!k) return { ok: false, shape: false };
    if (mine && k === mine) return { ok: true, kind: 'tracking', value: String(label || '').trim() };
    const candidates = shopeeOrderCandidates(raw);
    if (ord && (candidates.includes(ord) || k === ord)) {
      return { ok: true, kind: 'order', value: String(order || '').trim() };
    }
    const mineTracking = isShopeeTracking(mine);
    const sameTrackingPrefix = mineTracking && k.length >= 3 && k.startsWith(mine.slice(0, 3));
    const shape = isShopeeTracking(k) || sameTrackingPrefix || (ord && isShopeeOrder(k) && isShopeeOrder(ord));
    return { ok: false, shape };
  }
  function restorePackedItems(items) {
    if (!Array.isArray(items)) return false;
    let changed = false;
    items.forEach(item => {
      const qty = Math.max(0, parseInt(item && item.qty, 10) || 0);
      if (item && item.scanned !== qty) {
        item.scanned = qty;
        if (item.manual !== undefined) item.manual = 0;
        changed = true;
      }
    });
    return changed;
  }

  function printSheets(sheets, heading, PACK_URL){
    if (!global.qrcode){ alert('QRを作る部品を読み込めませんでした。ページを開き直してください'); return; }
    const e = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const shelfOf = x => String(x.shelf ?? x.shelfNumber ?? x.shelf_number ?? x.place ?? x.location ?? x.tana ?? '').trim();
    const now = new Date();
    const stamp = now.getFullYear()+'/'+(now.getMonth()+1)+'/'+now.getDate()+' '+String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');
    const blocks = sheets.map(s => {
      const q = qrcode(0, 'M'); q.addData(PACK_URL + '#' + sheetHash(s, PACK_URL)); q.make();
      const total = s.items.reduce((a, x) => a + x.qty, 0);
      return '<div class="blk"><div class="txt"><div class="oid">' + e(s.orderId) + '</div>' +
        (s.sub ? '<div class="sub">' + e(s.sub) + '</div>' : '') +
        '<table><thead><tr><th>棚番</th><th>コード</th><th>商品名</th><th class="n">数量</th></tr></thead><tbody>' +
        s.items.map(x => { const shelf = shelfOf(x); return '<tr><td class="s">' + (shelf && shelf !== '-' ? '<b>' + e(shelf) + '</b>' : '-') + '</td><td class="c">' + (x.unknown ? '<b>目視</b>' : e(x.code)) + '</td><td>' + e(x.name) + '</td><td class="n"><b>' + x.qty + '</b></td></tr>'; }).join('') +
        '</tbody></table><div class="sum">' + s.items.length + '品目・合計 ' + total + '点</div></div>' +
        '<div class="qr"><img src="' + q.createDataURL(4, 2) + '" alt=""><div>梱包くんで読む</div></div></div>';
    }).join('');
    const html = '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>梱包チェック 検品シート</title><style>' +
      "@page{size:A4;margin:10mm}body{font-family:'BIZ UDPGothic','Hiragino Sans','Yu Gothic',Meiryo,sans-serif;color:#000;font-size:15px;line-height:1.45;margin:0}" +
      'h1{font-size:20px;margin:0 0 2px}.meta{margin:0 0 8px;font-size:13px}' +
      '.blk{display:flex;gap:12px;border:2px solid #000;border-radius:6px;padding:10px;margin-bottom:10px;page-break-inside:avoid}' +
      '.txt{flex:1;min-width:0}.oid{font-size:22px;line-height:1.25;font-weight:700;word-break:break-all}.sub{font-size:14px;margin:2px 0 6px}' +
      'table{width:100%;border-collapse:collapse}th,td{border:1px solid #444;padding:6px 7px;text-align:left;vertical-align:middle}th{background:#eee;font-size:13px;font-weight:700}td{font-size:15px}' +
      'td.s{font-size:16px;word-break:break-word}td.s b{font-size:17px}td.c{font-size:14px;white-space:nowrap;font-variant-numeric:tabular-nums}td.n,th.n{text-align:right;white-space:nowrap}td.n b{font-size:20px}.sum{text-align:right;font-size:14px;font-weight:700;margin-top:5px}' +
      '.qr{flex:none;text-align:center;font-size:12px}.qr img{width:36mm;height:36mm;image-rendering:pixelated;display:block}' +
      '</style></head><body><h1>梱包チェック 検品シート</h1><p class="meta">' + e(heading || '') + '　｜　' + sheets.length + '件　｜　作成 ' + stamp + '</p>' + blocks + '</body></html>';
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(fr);
    fr.contentDocument.open(); fr.contentDocument.write(html); fr.contentDocument.close();
    setTimeout(() => { fr.contentWindow.focus(); fr.contentWindow.print(); setTimeout(() => fr.remove(), 1000); }, 400);
  }

  global.PackQr = {
    parse,
    sheetHash,
    printSheets,
    safeDecode,
    shopeeLoose,
    normalizeShopeeLabel,
    isShopeeTracking,
    isShopeeOrder,
    shopeeOrderCandidates,
    shopeeLabelMatch,
    restorePackedItems,
    VERSION: 2
  };
})(window);
