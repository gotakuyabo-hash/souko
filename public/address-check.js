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

    // ---- 郵便番号 → 住所（zipcloud・JSONP） ----
    const cache = new Map();   // 郵便番号 → Promise<結果の配列 | null>
    let seq = 0;

    function lookup(zip) {
        if (cache.has(zip)) return cache.get(zip);
        const p = new Promise((resolve, reject) => {
            const cb = '__addrChk' + (++seq);
            const s = document.createElement('script');
            const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, 8000);
            function cleanup() { clearTimeout(timer); delete global[cb]; s.remove(); }
            global[cb] = json => {
                cleanup();
                if (!json || json.status !== 200) { reject(new Error(json && json.message || 'error')); return; }
                resolve((json.results || []).map(r => ({
                    pref: r.address1, city: r.address2, town: r.address3
                })));
            };
            s.onerror = () => { cleanup(); reject(new Error('network')); };
            s.src = `https://zipcloud.ibsnet.co.jp/api/search?zipcode=${zip}&limit=20&callback=${cb}`;
            document.head.appendChild(s);
        });
        // 通信エラーは覚えない（次回もう一度試す）
        p.catch(() => cache.delete(zip));
        cache.set(zip, p);
        return p;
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

    global.AddressCheck = { check, compare, lookup, OLD_WARDS, normalize: norm };
})(window);
