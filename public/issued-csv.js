/* =============================================================
   発行済みCSVの読み取り（共通部品）issued-csv.js
   ヤマトB2クラウド・佐川e飛伝の「発行済みCSV」から、送り状の行を取り出す。
   見出しあり（e飛伝など）は見出しの名前で列を探す・見出しなしはヤマトB2の発行済み。
   e飛伝で削除した送り状（削除区分）は rows に入れず deleted に入れる。

   使っているアプリ：まとまるくん・cloudfanding（コックピットと同じ読み方）
     <script src="issued-csv.js"></script>
     const r = await IssuedCsv.readFile(file);
     // r.rows   : [{ carrier:'yamato'|'sagawa', tracking, date:'YYYY-MM-DD', name, orderNo, type, cool, frozen, texts:[品名・記事], file }]
     //            cool：クール区分の値そのまま／frozen：冷凍なら true（ヤマト 1・佐川 003・「冷凍」の文字）
     // r.deleted: [{ carrier, tracking, date }]
     // r.error  : 読めなかったときの理由
   ============================================================= */
(function (global) {
  'use strict';
  function issuedReadText(file){
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('ファイルを読み込めませんでした：' + file.name));
      fr.onload = e => { let t; try { t = new TextDecoder('utf-8', { fatal:true }).decode(e.target.result); } catch (_) { t = new TextDecoder('shift_jis').decode(e.target.result); } resolve(t.replace(/^﻿/, '')); };
      fr.readAsArrayBuffer(file);
    });
  }
  function issuedParseCsv(text){
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  function issuedDate(s){
    const t = String(s || '').trim();
    let m = t.match(/(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})/); if (m) return `${m[1]}-${String(m[2]).padStart(2,'0')}-${String(m[3]).padStart(2,'0')}`;
    m = t.match(/^(\d{4})(\d{2})(\d{2})$/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    return '';
  }
  // クール区分が冷凍か（ヤマトB2：0通常・1冷凍・2冷蔵／佐川e飛伝：001通常・002冷蔵・003冷凍）
  function isFrozenCool(v, carrier){
    const t = String(v == null ? '' : v).normalize('NFKC').trim();
    if (!t) return false;
    if (/冷凍/.test(t)) return true;
    if (/冷蔵|通常|常温/.test(t)) return false;
    return carrier === 'sagawa' ? /^0*3$/.test(t) && t.length === 3 : t === '1';
  }
  // コックピットと同じ読み方（見出しありは見出しの名前で列を探す・見出しなしはヤマトB2の発行済み）
  function issuedRowsFromCsv(rows, fileName){
    const out = [], deleted = [], clean = v => String(v == null ? '' : v).trim();
    const head = (rows[0] || []).map(clean);
    if (head.some(h => /伝票番号|送り状|出荷日|お届け先/.test(h))) {
      const find = re => head.findIndex(h => re.test(h));
      const sagawa = head.some(h => /お問い?合せ(?:送り状|番号)|問合せ(?:送り状|番号)|お問い合わせ(?:送り状|番号)|佐川|元着区分/.test(h))
        || /佐川|e飛伝|sagawa/i.test(fileName);
      const cTrk = find(/伝票番号|お問い?合せ(?:送り状|番号)|問合せ(?:送り状|番号)|お問い合わせ(?:送り状|番号)|送り状(No|番号|NO)/), cDate = find(/出荷(予定)?日/);
      const cName = head.findIndex(h => /^お届け先名(称)?[1１]?$/.test(h) || /^お届け先名称[1１]/.test(h));
      const cTel = head.findIndex(h => /^お届け先電話番号/.test(h));
      const cZip = head.findIndex(h => /^お届け先郵便番号/.test(h));
      const cOrder = find(/お客様管理番号/), cType = find(/送り状種類/), cDel = find(/^削除区分$/), cCool = find(/クール/);   // e飛伝で削除した送り状は保存しない
      const cTexts = head.map((h, i) => /品名|記事/.test(h) ? i : -1).filter(i => i >= 0);
      const cItem2 = head.findIndex(h => /^品名\s*[2２]$/.test(String(h).normalize('NFKC').replace(/[\u3000 ]/g, '')));
      const cItem3 = head.findIndex(h => /^品名\s*[3３]$/.test(String(h).normalize('NFKC').replace(/[\u3000 ]/g, '')));
      if (cTrk < 0) return { rows:[], error:`${fileName}：追跡番号の列が見つかりません` };
      rows.slice(1).forEach(r => {
        const trk = clean(r[cTrk]).replace(/[^0-9]/g, ''); if (trk.length < 10) return;
        // e飛伝で削除した送り状：保存しない。保存済みなら取り消しにする（作り直したときに古い送り状を使わないため）
        if (cDel >= 0 && clean(r[cDel]) && clean(r[cDel]) !== '0') { deleted.push({ carrier: sagawa ? 'sagawa' : 'yamato', tracking:trk, date: cDate >= 0 ? issuedDate(r[cDate]) : '' }); return; }
        const texts = cTexts.map(i => clean(r[i])).filter(Boolean);
        // 品名欄は文字数制限で受注番号が切れるため、照合キーには使わない。
        // 佐川の品名2は「No:受注番号」（まとまるくん・USくん・Robot-in）か固定16桁数字（以前の送り状）。お客様管理番号はRobot-inの識別子。
        const managementNo = cOrder >= 0 ? clean(r[cOrder]) : '';
        let fixedNo = '';
        const noOrder = sagawa && cItem2 >= 0 && global.ShipKeys && ShipKeys.sagawaItemOrderNo ? ShipKeys.sagawaItemOrderNo(r[cItem2]) : '';
        if (noOrder) fixedNo = ShipKeys.sagawaManagementNo(noOrder);   // 照合用の16桁は受注番号から計算する
        else if (sagawa && cItem2 >= 0) {
          const m = clean(r[cItem2]).match(/(?:^|[^0-9])([0-9]{16})(?:[^0-9]|$)/);
          if (m) fixedNo = m[1];
        }
        const itemOrderNo = sagawa && cItem3 >= 0 ? clean(r[cItem3]) : '';
        const orderNo = noOrder || itemOrderNo || managementNo;
        out.push({ carrier: sagawa ? 'sagawa' : 'yamato', tracking:trk, date: cDate >= 0 ? issuedDate(r[cDate]) : '', name: cName >= 0 ? clean(r[cName]) : '',
          tel:cTel >= 0 ? clean(r[cTel]) : '', zip:cZip >= 0 ? clean(r[cZip]) : '',
          orderNo, managementNo, fixedNo, type: cType >= 0 ? clean(r[cType]) : '',
          cool: cCool >= 0 ? clean(r[cCool]) : '', frozen: cCool >= 0 && isFrozenCool(r[cCool], sagawa ? 'sagawa' : 'yamato'), texts, file:fileName });
      });
    } else {
      rows.forEach(r => {
        const trk = clean(r[3]).replace(/[^0-9]/g, ''); if (!/^\d{10,12}$/.test(trk)) return;
        const orderNo = clean(r[32]) || clean(r[0]);
        out.push({ carrier:'yamato', tracking:trk, date:issuedDate(r[4]), name:clean(r[15]), orderNo, type:clean(r[1]),
          cool:clean(r[2]), frozen:isFrozenCool(r[2], 'yamato'),   // ヤマトB2の発行済み：3列目がクール区分
          texts:[26,27,28,29,30,31,32].map(i => clean(r[i])).filter(Boolean), file:fileName });
      });
    }
    return { rows:out, deleted };
  }

  async function readFile(file) {
    return issuedRowsFromCsv(issuedParseCsv(await issuedReadText(file)), file.name);
  }
  global.IssuedCsv = { readText: issuedReadText, parse: issuedParseCsv, date: issuedDate, fromRows: issuedRowsFromCsv, readFile, isFrozenCool, VERSION: 3 };
})(window);
