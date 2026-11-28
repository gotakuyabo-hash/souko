/* =============================================================
   住所チェック（共通部品）address-check.js
   郵便番号から引いた住所と、入力された住所の「都道府県・市区町村・区」が
   合っているかを確かめます。浜松市の旧区名（2024年1月の区の再編）も検知します。

   使い方：
     <script src="address-check.js"></script>
     const r = await AddressCheck.check('432-8013', '静岡県浜松市中区広沢2丁目53-6');
     // r.status  : 'ok'（問題なし）/ 'warn'（要確認）/ 'error'（明らかに違う）/ 'skip'（郵便番号なし等）
     // r.messages: 理由の文（配列）
     // r.zipAddress: 郵便番号の住所（例：静岡県浜松市中央区広沢）
     // r.suggest : 直した住所の候補（旧区名のときなど。なければ空）

     郵便番号の住所がすでに手元にあるアプリは、通信なしの同期版を使えます：
     const r = AddressCheck.compare('静岡県浜松市中区広沢2-53-6', { pref:'静岡県', city:'浜松市中央区' }, '4328013');

   郵便番号の検索は zipcloud（無料・登録不要）を使います。
   同じ郵便番号は1回だけ問い合わせます（ページを開いている間は覚えておく）。

   ほかにできること（まとまるくん・USくんで共通）
     AddressCheck.zipcloudLookup('4328013')   郵便番号 → { pref, city, towns … }（見つからない:null／通信エラー:undefined）
     AddressCheck.convertEnglishAddressEx(英語の住所, 上の結果, '4328013') → { addr:日本語の住所, notes:[要確認] }
   ============================================================= */
(function (global) {
    'use strict';

    // ---- 区の再編・廃止された区名（ここに足せば全アプリに効きます） ----
    const OLD_WARDS = [
        {
            city: '浜松市',
            re: /浜松市(中|東|西|南|北|浜北)区/,
            note: '浜松市は2024年1月に区が再編され、中央区・浜名区・天竜区の3区になりました'
        }
    ];

    const PREFS = ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県',
        '埼玉県', '千葉県', '東京都', '神奈川県', '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
        '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県', '鳥取県', '島根県',
        '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県',
        '大分県', '宮崎県', '鹿児島県', '沖縄県'];

    // ---- 表記をそろえる ----
    function toHalf(s) {
        return String(s ?? '').replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    }
    function norm(s) {
        return toHalf(s)
            .replace(/[\s　]+/g, '')
            .replace(/[ヶｹ]/g, 'ケ')       // 鎌ヶ谷市 / 鎌ケ谷市 の違いを同じに扱う
            .replace(/^'/, '');
    }
    function zip7(postal) {
        const d = toHalf(postal).replace(/\D/g, '');
        return d.length === 6 ? '0' + d : d;    // Excelで先頭の0が消えた場合
    }
    function prefOf(addr) {
        return PREFS.find(p => addr.startsWith(p)) || '';
    }

    // ---- 郵便番号 → 住所（zipcloud・JSONP。登録不要・無料） ----
    // 同じ郵便番号は1回だけ問い合わせる（ページを開いている間は覚えておく）。通信エラーは覚えない
    const rawCache = new Map();   // 郵便番号7桁 → Promise<結果の配列 | null（見つからない）>
    let seq = 0;
    function zipRaw(zip) {
        if (rawCache.has(zip)) return rawCache.get(zip);
        const p = new Promise((resolve, reject) => {
            const cb = '__addrChk' + (++seq) + '_' + zip;
            const s = document.createElement('script');
            const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, 8000);
            function cleanup() { clearTimeout(timer); try { delete global[cb]; } catch (e) {} s.remove(); }
            global[cb] = json => {
                cleanup();
                if (!json || json.status !== 200) { reject(new Error(json && json.message || 'error')); return; }
                resolve(json.results && json.results.length ? json.results : null);
            };
            s.onerror = () => { cleanup(); reject(new Error('network')); };
            s.src = `https://zipcloud.ibsnet.co.jp/api/search?zipcode=${zip}&limit=20&callback=${cb}`;
            document.head.appendChild(s);
        });
        p.catch(() => rawCache.delete(zip));
        rawCache.set(zip, p);
        return p;
    }
    // 住所チェック用：[{ pref, city, town }]（見つからなければ空の配列）
    function lookup(zip) {
        return zipRaw(zip).then(r => (r || []).map(x => ({ pref: x.address1, city: x.address2, town: x.address3 })));
    }
    // まとまるくん・USくんの形：{ pref, prefKana, city, cityKana, town, townKana, towns:[{town,townKana}] }
    //   見つからない郵便番号は null、通信できなかったときは undefined（エラーにはしない）
    function zipcloudLookup(z7) {
        return zipRaw(zip7(z7)).then(r => {
            if (!r) return null;
            const towns = r.filter(x => x.address2 === r[0].address2).map(x => ({ town: x.address3, townKana: x.kana3 }));
            return { pref: r[0].address1, prefKana: r[0].kana1, city: r[0].address2, cityKana: r[0].kana2,
                     town: towns[0].town, townKana: towns[0].townKana, towns };
        }, () => undefined);
    }

    // 住所に、郵便番号の市区町村が入っているか
    // 郡は省略して書かれることがあるので、郡のあとだけでもOKにする（隠岐郡隠岐の島町 → 隠岐の島町）
    function hasCity(addr, city) {
        const c = norm(city);
        if (addr.includes(c)) return true;
        const m = c.match(/^.+?郡(.+)$/);
        return !!(m && addr.includes(m[1]));
    }

    // 政令市なら「市」と「区」に分ける（浜松市中央区 → 浜松市 / 中央区）
    function splitWard(city) {
        const m = norm(city).match(/^(.+?市)(.+区)$/);
        return m ? { base: m[1], ward: m[2] } : null;
    }

    // ---- チェック本体（同期）：郵便番号の住所がすでに手元にあるとき ----
    // zipInfo：{ pref, city, town? } か、その配列。
    //          null ＝ 郵便番号が見つからなかった ／ undefined ＝ まだ調べていない・調べられなかった
    function compare(address, zipInfo, postal) {
        const addr = norm(address);
        const res = { status: 'ok', messages: [], zipAddress: '', suggest: '' };
        const warn = (m, level) => {
            res.messages.push(m);
            if (level === 'error' || res.status !== 'error') res.status = level || 'warn';
        };
        if (!addr) return { ...res, status: 'skip', messages: ['住所が空です'] };

        // 1) 廃止された区名（郵便番号がなくても分かる）
        const old = OLD_WARDS.find(o => o.re.test(addr));
        if (old) warn(`旧区名です。${old.note}`);

        if (postal !== undefined) {
            const zip = zip7(postal);
            if (!zip) {
                if (res.status === 'ok') res.status = 'skip';
                res.messages.push('郵便番号がないので、郵便番号との照合はしていません');
                return res;
            }
            if (zip.length !== 7) { warn('郵便番号が7桁ではありません', 'error'); return res; }
        }
        if (zipInfo === undefined) {
            if (res.status === 'ok') res.status = 'skip';
            res.messages.push('郵便番号の住所を調べられませんでした。あとでもう一度チェックしてください');
            return res;
        }
        const list = (Array.isArray(zipInfo) ? zipInfo : [zipInfo]).filter(Boolean);
        if (!list.length) {
            warn('この郵便番号の住所が見つかりません（会社・事業所用の番号か、番号の間違いの可能性）');
            return res;
        }
        const full = r => (r.pref || '') + (r.city || '') + (r.town && !/以下/.test(r.town) ? r.town : '');
        res.zipAddress = full(list[0]);

        // 2) 都道府県
        const pref = prefOf(addr);
        const prefOk = list.filter(r => !pref || r.pref === pref);   // 複数あれば、どれか1つに合えばOK
        if (!prefOk.length) {
            warn(`都道府県が郵便番号（${list[0].pref}）と違います`, 'error');
            return res;
        }
        // 3) 市区町村・区
        const hit = prefOk.find(r => hasCity(addr, r.city));
        if (hit) { res.zipAddress = full(hit); return res; }

        const r0 = prefOk[0];
        const sw = splitWard(r0.city);
        if (sw && addr.includes(sw.base)) {
            if (!old) warn(`区の記載が無いか、郵便番号（${sw.ward}）と違う区です`);
            // 直した住所の候補：「○○市」のあとの区名を、郵便番号の区に置き換える（元の空白などは残す）
            const src = String(address ?? '');
            const i = src.indexOf(sw.base);
            if (i >= 0) {
                const rest = src.slice(i + sw.base.length).replace(/^\s*[^0-9０-９\s]{1,4}?区/, '');
                res.suggest = src.slice(0, i) + sw.base + sw.ward + rest;
            }
        } else {
            warn(`市区町村が郵便番号（${r0.city}）と違います`, 'error');
        }
        return res;
    }

    // ---- チェック本体（非同期）：郵便番号をzipcloudで調べてから照合 ----
    async function check(postal, address) {
        const zip = zip7(postal);
        if (!norm(address) || zip.length !== 7) return compare(address, undefined, postal);
        let list;
        try { list = await lookup(zip); }
        catch (e) { list = undefined; }
        return compare(address, list === undefined ? undefined : (list.length ? list : null), postal);
    }

    /* ===== 英語住所 → 日本語（郵便番号の読みとローマ字を突き合わせて、重なる英語を外す） ===== */
    const EN_KANA_ROMA = {ア:'a',イ:'i',ウ:'u',エ:'e',オ:'o',カ:'ka',キ:'ki',ク:'ku',ケ:'ke',コ:'ko',サ:'sa',シ:'si',ス:'su',セ:'se',ソ:'so',タ:'ta',チ:'ti',ツ:'tu',テ:'te',ト:'to',ナ:'na',ニ:'ni',ヌ:'nu',ネ:'ne',ノ:'no',ハ:'ha',ヒ:'hi',フ:'hu',ヘ:'he',ホ:'ho',マ:'ma',ミ:'mi',ム:'mu',メ:'me',モ:'mo',ヤ:'ya',ユ:'yu',ヨ:'yo',ラ:'ra',リ:'ri',ル:'ru',レ:'re',ロ:'ro',ワ:'wa',ヲ:'o',ン:'n',ガ:'ga',ギ:'gi',グ:'gu',ゲ:'ge',ゴ:'go',ザ:'za',ジ:'zi',ズ:'zu',ゼ:'ze',ゾ:'zo',ダ:'da',ヂ:'zi',ヅ:'zu',デ:'de',ド:'do',バ:'ba',ビ:'bi',ブ:'bu',ベ:'be',ボ:'bo',パ:'pa',ピ:'pi',プ:'pu',ペ:'pe',ポ:'po',ヴ:'bu',ァ:'a',ィ:'i',ゥ:'u',ェ:'e',ォ:'o'};
    function normRoma(s){
      return String(s||'').toLowerCase().replace(/[^a-z]/g,'')
        .replace(/tch/g,'tt').replace(/sh/g,'sy').replace(/ch/g,'ty').replace(/ts/g,'t').replace(/j/g,'zy').replace(/f/g,'h')
        .replace(/(sy|ty|zy)i/g,(m,p)=>p[0]+'i').replace(/m(?=[bp])/g,'n').replace(/oh(?![aiueo])/g,'o').replace(/ou/g,'o')
        .replace(/([aiueo])\1/g,'$1');
    }
    function kanaToRoma(kana){
      const s = String(kana||'').normalize('NFKC');
      let out = '';
      for (let i=0; i<s.length; i++) {
        const c = s[i], n = s[i+1];
        if (c === 'ッ') { out += (EN_KANA_ROMA[n]||'').charAt(0); continue; }
        let r = EN_KANA_ROMA[c];
        if (r === undefined) continue;
        if (n && 'ャュョ'.includes(n)) { r = r.replace(/i$/,'') + 'y' + ({ャ:'a',ュ:'u',ョ:'o'})[n]; i++; }
        out += r;
      }
      return normRoma(out);
    }
    function romaTargets(z){
      const pref = new Set(), city = new Set(), town = new Set();
      const add = (set, r) => { if (r && r.length >= 2) set.add(r); };
      const p = kanaToRoma(z.prefKana); add(pref, p); add(pref, p.replace(/(ken|hu|to|do)$/,''));
      const c = kanaToRoma(z.cityKana); add(city, c);
      const pieces = [];
      c.split('gun').forEach((x, i, arr) => { if (i < arr.length-1) { pieces.push(x, x+'gun'); } else pieces.push(x); });
      pieces.slice().forEach(x => { const m = x.match(/^(.+si)(.+ku)$/); if (m) pieces.push(m[1], m[2]); });
      pieces.forEach(x => { add(city, x); add(city, x.replace(/(si|ku|tyo|mati|son|mura)$/,'')); });
      // 町名：郵便番号に町名が複数あるときは、住所に書かれているものを使う
      const townOf = {};
      const towns = (z.towns && z.towns.length) ? z.towns : [{ town: z.town, townKana: z.townKana }];
      towns.forEach(x => {
        if (!x.town || /[（(]|以下/.test(x.town)) return;
        const t = kanaToRoma(x.townKana);
        [t, t.replace(/(tyo|mati)$/,'')].forEach(r => { if (r && r.length >= 2) { town.add(r); townOf[r] = x.town; } });
      });
      return { pref, city, town, townOf };
    }
    // 英語住所によく付く語：国名は消す。市・区・県などの英語は、地名のすぐ後ろにあるときだけ消す
    const EN_COUNTRY = /^(japan|jpn|jp|nippon)\.?$/i;
    const EN_SUFFIX  = /^(city|ward|town|village|prefecture|pref|ken|shi|ku|cho|chou|machi|mura|son|gun|county|district|to|fu|do)\.?$/i;
    const EN_ROOM    = /^(apt|apartment|room|rm|unit|no|#)\.?$/i;
    // 戻り値：{ addr:日本語にした住所, notes:[確認してほしい点] }
    function convertEnglishAddressEx(en, z, zip7){
      const base = z.pref + z.city, notes = [];
      let s = String(en||'').normalize('NFKC');
      // 住所の中に書かれた郵便番号は消す
      s = s.replace(/〒?\s*\d{3}\s*-?\s*\d{4}(?!\d)/g, m => (!zip7 || m.replace(/\D/g,'')===zip7) ? ' ' : m);
      // 「2 Chome-8-1」「2-chome 8-1」「8-ban 1-go」→「2-8-1」の形に
      s = s.replace(/(\d+)\s*-?\s*chome\b\s*-?\s*/gi, '$1-')
           .replace(/(\d+)\s*-?\s*banchi\b\s*-?\s*/gi, '$1-')
           .replace(/(\d+)\s*-?\s*ban\b\s*-?\s*/gi, '$1-')
           .replace(/(\d+)\s*-?\s*go\b/gi, '$1')
           .replace(/(\d)\s*-\s*(?=\d)/g, '$1-').replace(/(\d)-(?=[\s,]|$)/g, '$1');
      if (!z.prefKana) return { addr: base + ' ' + s.replace(/\s+/g,' ').trim(), notes:['読みが取れないため前に付けただけ'] };
      const T = romaTargets(z);
      const tk = s.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/([A-Za-z])(\d)/g,'$1 $2').replace(/#\s*/g,'# ')
                  .split(/[\s,]+/).filter(Boolean);
      const keep = []; let removed = 0, townHit = false, townJa = '';
      for (let i = 0; i < tk.length; ) {
        if (EN_COUNTRY.test(tk[i])) { i++; continue; }
        let hit = 0;
        for (const n of [3,2,1]) {
          if (i+n > tk.length) continue;
          const seg = tk.slice(i, i+n);
          if (seg.some(x => /\d/.test(x))) continue;
          const r = normRoma(seg.join(''));
          if (r.length < 2) continue;
          if (T.pref.has(r) || T.city.has(r)) { hit = n; break; }
          if (T.town.has(r)) { hit = n; townHit = true; townJa = T.townOf[r]; break; }
        }
        if (hit) {
          i += hit; removed += hit;
          while (i < tk.length && EN_SUFFIX.test(tk[i])) i++;   // 「Shinjuku City」の City など
        } else { keep.push(tk[i]); i++; }
      }
      if (!removed) return { addr: base + ' ' + s.replace(/\s+/g,' ').trim(), notes:['地名が読み取れず、前に付けただけ'] };
      if (!townHit) {
        const ts = ((z.towns && z.towns.length) ? z.towns.map(x => x.town) : [z.town]).filter(t => t && !/[（(]|以下/.test(t));
        if (ts.length) notes.push('町名（'+ts.slice(0,3).join('・')+(ts.length>3?'など':'')+'）が見つからない');
      }

      // 残った語を「番地」「建物名」「部屋番号」に分けて、日本の順番に並べ直す
      const isBan = x => /^\d+(-\d+)+$/.test(x);
      let ban = '', room = '', bld = [];
      const banIdx = keep.findIndex(isBan);
      if (banIdx < 0) {
        // ハイフン付きの番地が無いときは並べ替えない
        if (keep.some(x => /^\d+$/.test(x))) notes.push('番地の区切りが分からない');
        const jp = base + townJa;
        return { addr: keep.length ? jp + (/^\d/.test(keep[0]) ? '' : ' ') + keep.join(' ') : jp, notes };
      }
      ban = keep[banIdx];
      const rest = keep.filter((_, i) => i !== banIdx);
      for (let i = 0; i < rest.length; i++) {
        const x = rest[i];
        if (EN_ROOM.test(x) && rest[i+1] && /^\d+[A-Za-z]?$/.test(rest[i+1])) { room = rest[i+1]; i++; continue; }
        if (/^\d+[A-Za-z]?$/.test(x) && !room) { room = x; continue; }
        bld.push(x);
      }
      if (bld.length && bld.every(x => EN_SUFFIX.test(x))) bld = [];
      const tail = [bld.join(' '), room].filter(Boolean).join(' ');
      const jp = base + townJa + ban;
      return { addr: tail ? jp + ' ' + tail : jp, notes };
    }
    function convertEnglishAddress(en, z, zip7){ return convertEnglishAddressEx(en, z, zip7).addr; }

    global.AddressCheck = { check, compare, lookup, zipcloudLookup, convertEnglishAddressEx, convertEnglishAddress, OLD_WARDS, normalize: norm, VERSION: 2 };
})(window);
