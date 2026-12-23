/* =============================================================
   朝礼スクリーンセーバー（共通部品）morning-saver.js
   しばらく操作がないとき、今日の朝礼・共有事項（checklist.html と同じGASのデータ）と
   連絡くんの最新の共有ノート3件（横に3列・全文）、依頼くんの未対応件数、今日の出荷件数を全画面で表示する。表示は読むだけ（タスクのレ点は checklist.html で付ける）。
   画面の横幅いっぱいを使う。スクロールしないで1画面に収める：朝礼は入りきらないとき列を増やし（最大3列、広い画面は4列）、次に文字を少し小さくし、
   それでも入らない行は「ほかN行」にまとめる。Docの箇条書きの階層（・◦▪▫と字下げ）もそのまま出す。
   朝礼の左上には、ごみの日・ダンボール回収を小さく出す。収集日の決まりは checklist.html の
   GARBAGE_SCHEDULE などをそのまま読んで使う（収集日を直すのは checklist.html だけでよい）。

   見出しの行（題名と時計のあいだ）には、時間割の「今やること」と「次」を出す（平日9:00〜18:00だけ）。
   時間割は、チェックリストの「🕐 時間割」で保存したもの（setTimetable）を使う。保存がまだなら checklist.html の JIKAN_TIMETABLE・JIKAN_CHECKS を使う。

   ・タップ／クリック／キー入力（バーコードスキャナ含む） → すぐ消える
   ・マウスを動かしただけでは消えない（表示していないときは、1分の数え直しになる）
   ・消すときに入力を止めないので、スキャンした1回目はそのまま元の画面の入力になる
   ・canShow() が false のあいだ（作業中など）は表示しない

   使い方
     <script src="morning-saver.js"></script>
     MorningSaver.init({ idleMs: 60000, canShow: () => true });
     MorningSaver.setNotes([{ title, content, category, author, createdAtMs, pinned }, …])   // 新しい順に最大3件
     MorningSaver.setRequests([{ label, pending, today }, …], atMs)   // 依頼くんの未対応件数（atMs＝集計した時刻、なければ今）
     MorningSaver.setShipments(date, record)   // 今日の出荷件数（shukka_records/{date} の中身をそのまま渡す。今日の日付のときだけ出す）
     MorningSaver.setMemo(date, memo)   // 休憩引き継ぎメモ（warehouse_reports/{date} の breakMemo {text, at}。今日の日付で、文があるときだけ上に出す）
     MorningSaver.show()   // 今すぐ出す（開いた直後など）。canShow() が false なら出さない
     MorningSaver.open()   // 手動で出す（ボタン用）。作業中（canShow() が false）でも、朝礼データがなくても出す
   ※ 朝礼データの読み方は checklist.html の renderMorning() と合わせている。
     checklist.html 側の読み方を変えたときは、こちらも合わせて直す。
   ============================================================= */
(function (global) {
  'use strict';

  const MORNING_GAS_URL = 'https://script.google.com/macros/s/AKfycbxOQvHX9uYfXwoF2g_aNwVxLwYn3yQTadHR-ZNkBtmtsnvnlv5QLVWkje_yjknCiHen3w/exec';
  const REFRESH_MS = 10 * 60 * 1000;   // 朝礼データを読み直す間隔（表示する直前に、これより古ければ読み直す）

  const CHECK_MIN = 5;   // キャンセル確認を黄色で出す分数

  const S = {
    idleMs: 60000, canShow: () => true,
    date: '', data: null, loadedAt: 0, loading: null,
    timer: null, shown: false, root: null, body: null, clock: null, clockTimer: null,
    lastMove: null, notes: [], garbage: null, garbageDate: '', garbageLoading: null,
    reqs: null, reqsAt: 0, reqEl: null,
    ship: null, shipDate: '', shipEl: null, barEl: null, nowEl: null, jikan: null, jikanSaved: null, manual: false,
    memo: null, memoDate: '', memoEl: null
  };

  const todayJST = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  const hhmm = () => new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });

  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  /* ---------- 朝礼データの読み方（checklist.html と同じ決まり） ---------- */
  function itemText(item) {
    if (typeof item === 'string') return item;
    if (!item || typeof item !== 'object') return '';
    return item.text ?? item.content ?? item.body ?? item.title ?? item.name ?? '';
  }
  function headingOf(o) {
    return String(o?.heading ?? o?.styleType ?? o?.namedStyleType ?? o?.paragraphStyle ?? '').toUpperCase();
  }
  function headingLevel(o) {
    const hd = headingOf(o);
    if (/HEADING_?1|HEADING 1|TITLE/.test(hd)) return 1;
    if (/HEADING_?2|HEADING 2/.test(hd)) return 2;
    if (/HEADING_?3|HEADING 3/.test(hd)) return 3;
    return 0;
  }
  function numOf(v) {
    if (v === undefined || v === null || v === '') return null;
    const n = typeof v === 'number' ? v : parseFloat(String(v));
    return Number.isFinite(n) ? n : null;
  }
  function itemLevel(item) {
    if (!item || typeof item !== 'object') return 1;
    const hl = headingLevel(item);
    if (hl) return hl;
    for (const k of ['level', 'depth', 'hierarchyLevel', 'hierarchy_level']) {
      const n = numOf(item[k]); if (n !== null) return Math.max(1, Math.round(n));
    }
    for (const k of ['nestingLevel', 'nesting', 'nesting_level', 'indentLevel', 'indent_level', 'indent', 'listIndent', 'listIndentLevel', 'leftIndent']) {
      const n = numOf(item[k]); if (n !== null) return Math.max(1, Math.round(n) + 1);
    }
    return 1;
  }
  function flatten(items, baseLevel, path) {
    baseLevel = baseLevel || 1; path = path || 'root';
    const out = [];
    const list = Array.isArray(items) ? items : [];
    const zeroBased = list.some(it => it && typeof it === 'object' && Number(it.level) === 0 && it.level !== '' && it.level !== null);
    list.forEach((item, i) => {
      const p = path + '_' + i;
      if (typeof item === 'string') {
        if (item.trim()) out.push({ item, text: item, level: baseLevel, path: p });
        return;
      }
      if (!item || typeof item !== 'object') return;
      const text = String(itemText(item));
      const explicit = ['level', 'depth', 'hierarchyLevel', 'hierarchy_level', 'nestingLevel', 'nesting', 'nesting_level', 'indentLevel', 'indent_level', 'indent', 'listIndent', 'listIndentLevel', 'leftIndent', 'heading', 'styleType', 'namedStyleType', 'paragraphStyle']
        .some(k => item[k] !== undefined && item[k] !== null && item[k] !== '');
      let level = explicit ? itemLevel(item) : baseLevel;
      if (zeroBased && item.level !== undefined && item.level !== null && item.level !== '' && !headingOf(item)) {
        const n = Number(item.level);
        if (Number.isFinite(n)) level = Math.max(baseLevel, n + baseLevel);
      }
      if (baseLevel > 1 && level < baseLevel) level = baseLevel;
      if (text.trim()) out.push({ item, text, level, path: p });
      const children = item.children ?? item.subitems ?? item.subItems ?? item.nested ?? item.items;
      if (Array.isArray(children)) out.push(...flatten(children, level + 1, p));
    });
    return out;
  }
  function tableData(value) {
    if (!value) return null;
    if (Array.isArray(value)) {
      const rows = value.filter(r => Array.isArray(r) && r.some(c => String(c ?? '').trim()));
      return rows.length ? { headers: null, rows } : null;
    }
    if (typeof value !== 'object') return null;
    const headers = Array.isArray(value.headers) ? value.headers : null;
    const rv = Array.isArray(value.rows) ? value.rows : (Array.isArray(value.body) ? value.body : null);
    const rows = rv && rv.filter(r => Array.isArray(r) && r.some(c => String(c ?? '').trim()));
    return rows && rows.length ? { headers, rows } : null;
  }
  function isTaskBlock(section, block) {
    if ([block?.subtitle, block?.title].some(v => /担当者[:：].*アクション内容|期限[・／/]備考/.test(String(v || '').replace(/\s/g, '')))) return false;
    return [section?.title, block?.subtitle, block?.title, block?.kind]
      .some(v => /決定事項|アクション(?:アイテム)?(?!内容)|ToDo|TODO|タスク/i.test(String(v || '').replace(/\s/g, '')));
  }
  function elementDepth(el, rawText, isList) {
    for (const k of ['nestingLevel', 'nesting', 'nesting_level', 'indentLevel', 'indent_level', 'listIndentLevel', 'level0']) {
      const n = numOf(el[k]); if (n !== null && n >= 0 && n <= 8) return Math.round(n);
    }
    for (const k of ['depth', 'hierarchyLevel', 'hierarchy_level', 'level']) {
      const n = numOf(el[k]); if (n !== null && n >= 1 && n <= 9) return Math.round(n) - 1;
    }
    for (const k of ['indentStart', 'indent_start', 'leftIndent', 'indent', 'listIndent', 'indentFirstLine']) {
      const n = numOf(el[k]); if (n === null) continue;
      if (n <= 8 && Number.isInteger(n) && k !== 'indentStart' && k !== 'indent_start') return n;
      const steps = Math.round(n / 36);
      return Math.max(0, isList ? steps - 1 : steps);
    }
    const lead = (String(rawText || '').match(/^[\t 　]+/) || [''])[0];
    if (lead) {
      let d = 0, sp = 0;
      for (const ch of lead) { if (ch === ' ') sp++; else d++; }
      d += Math.floor(sp / 2);
      if (d > 0) return d;
    }
    return null;
  }
  function isSameDate(data, target) {
    if (!data || typeof data !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(String(target || ''))) return false;
    const [, ys, ms, ds] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(target);
    const Y = Number(ys), M = Number(ms), D = Number(ds);
    for (const v of [data.date, data.meta?.date, data.id]) {
      const s = String(v || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s === target;
      if (/^\d{8}$/.test(s)) return s === ys + ms + ds;
    }
    for (const raw of [data.title, data.id, data.meta?.updatedAt, data.meta?.updated_at]) {
      const t = String(raw || ''), c = [];
      for (const m of t.matchAll(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/g)) c.push([+m[1], +m[2], +m[3]]);
      for (const m of t.matchAll(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/g)) c.push([+m[1], +m[2], +m[3]]);
      for (const m of t.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})(?!\d)/g)) c.push([Y, +m[1], +m[2]]);
      for (const m of t.matchAll(/(\d{1,2})月(\d{1,2})日/g)) c.push([Y, +m[1], +m[2]]);
      if (c.some(([y, m, d]) => y === Y && m === M && d === D)) return true;
    }
    return false;
  }

  /* ---------- 読み込み ---------- */
  function load(force) {
    const date = todayJST();
    if (!force && S.date === date && Date.now() - S.loadedAt < REFRESH_MS) return Promise.resolve(S.data);
    if (S.loading) return S.loading;
    S.loading = (async () => {
      try {
        const res = await fetch(MORNING_GAS_URL + '?action=latest_morning&date=' + encodeURIComponent(date) + '&_=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        if (!json || !json.ok) throw new Error((json && json.error) || '朝礼データの取得に失敗しました');
        const p = json.data && typeof json.data === 'object' ? json.data : json;
        S.data = Array.isArray(p.rows) ? null : ((Array.isArray(p.elements) || isSameDate(p, date)) ? p : null);
      } catch (e) {
        console.warn('morning-saver', e);
        if (S.date !== date) S.data = null;   // 日付が変わって読めなかったときは、前の日の朝礼を出さない
      } finally {
        S.date = date; S.loadedAt = Date.now(); S.loading = null;
      }
      return S.data;
    })();
    return S.loading;
  }

  /* ---------- ごみの日・ダンボール回収（checklist.html の決まりを読む） ---------- */
  const DOW = ['日', '月', '火', '水', '木', '金', '土'];
  function loadGarbage() {
    const date = todayJST();
    if (S.garbage && S.garbageDate === date) return Promise.resolve(S.garbage);
    if (S.garbageLoading) return S.garbageLoading;
    S.garbageLoading = (async () => {
      try {
        const res = await fetch('checklist.html', { cache: 'no-cache' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const src = await res.text();
        loadJikan(src);
        const pick = re => { const m = src.match(re); if (!m) throw new Error('ごみの日の決まりが見つかりません'); return m[0]; };
        const code = [
          pick(/const GARBAGE_SCHEDULE = \{[\s\S]*?\n\};/),
          pick(/const BIWEEKLY_BASE = \{[\s\S]*?\n\};/),
          pick(/const GARBAGE_OVERRIDES = \{[\s\S]*?\n\};/),
          "function parseDate(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }",
          "function fmtD(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }",
          pick(/function isBiweeklyDate\(date, baseDate\) \{[\s\S]*?\n\}/),
          pick(/function garbageItems\(date\) \{[\s\S]*?\n\}/),
          pick(/function cardboardCollection\(date\) \{[\s\S]*?\n\}/),
          'return { garbageItems, cardboardCollection };'
        ].join('\n');
        S.garbage = new Function(code)();
      } catch (e) {
        console.warn('morning-saver garbage', e);
        S.garbage = null;
      } finally {
        S.garbageDate = date; S.garbageLoading = null;
      }
      return S.garbage;
    })();
    return S.garbageLoading;
  }
  // 時間割（ごみの日と同じく checklist.html から読む。見つからなければ帯を出さないだけ）
  function loadJikan(src) {
    try {
      const code = [/const JIKAN_TIMETABLE = \[[\s\S]*?\n\];/, /const JIKAN_CHECKS = \[[\s\S]*?\n\];/, /const JIKAN_WORK_DAYS = \[[^\]]*\];/]
        .map(re => { const m = src.match(re); if (!m) throw new Error('時間割が見つかりません'); return m[0]; }).join('\n');
      S.jikan = new Function(code + '\nreturn { table: JIKAN_TIMETABLE, checks: JIKAN_CHECKS, days: JIKAN_WORK_DAYS };')();
    } catch (e) { console.warn('morning-saver jikan', e); S.jikan = null; }
  }
  function addDay(ymd, n) {
    const [y, m, d] = ymd.split('-').map(Number);
    const x = new Date(y, m - 1, d + n);
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  }
  function md(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return m + '/' + d + '(' + DOW[new Date(y, m - 1, d).getDay()] + ')';
  }
  function dutyNode() {
    const g = S.garbage;
    if (!g) return null;
    const today = todayJST();
    let items;
    try {
      const t1 = addDay(today, 1), t2 = addDay(today, 2);
      const i1 = g.garbageItems(t1), i2 = g.garbageItems(t2);
      let cb = '';
      for (let n = 0; n < 7; n++) {
        const d = addDay(today, n);
        if (g.cardboardCollection(d)) { cb = n === 0 ? '今日 ' + md(d) : n === 1 ? '明日 ' + md(d) : md(d); break; }
      }
      items = [
        ['明日の収集', md(t1), i1.length ? i1.join('・') : 'なし', i1.length > 0],
        ['明後日の収集', md(t2), i2.length ? i2.join('・') : 'なし', false]
      ];
      if (cb) items.push(['ダンボール回収', '', cb, /^(今日|明日)/.test(cb)]);
    } catch (e) { console.warn('morning-saver garbage', e); return null; }
    const box = h('div', 'ms-duty');
    box.append(h('div', 'ms-duty-title', '🗑 ごみの日・ダンボール回収'));
    items.forEach(([label, when, what, strong]) => {
      const row = h('div', 'ms-duty-row' + (strong ? ' is-on' : ''));
      row.append(h('span', 'ms-duty-label', label + (when ? ' ' + when : '')), h('span', 'ms-duty-what', what));
      box.append(row);
    });
    return box;
  }

  /* ---------- 表示を組み立てる（読むだけ） ---------- */
  function tableNode(t) {
    const table = h('table', 'ms-table');
    if (t.headers) {
      const tr = h('tr'), th = h('thead');
      t.headers.forEach(c => tr.append(h('th', '', c ?? '')));
      th.append(tr); table.append(th);
    }
    const tb = h('tbody');
    t.rows.forEach(r => { const tr = h('tr'); r.forEach(c => tr.append(h('td', '', c ?? ''))); tb.append(tr); });
    table.append(tb);
    return table;
  }
  const MARKS = ['•', '◦', '▪', '▫'];
  function lineNode(text, level, kind, item) {
    level = Math.max(0, Math.min(level, 3));
    const el = h('div', 'ms-line ms-' + kind);
    el.dataset.level = String(level);
    const mark = kind === 'task' ? '▶' : kind === 'done' ? '✓' : kind === 'li' ? MARKS[level] : '';
    if (mark) el.append(h('span', 'ms-mark', mark));
    const body = h('span', 'ms-body-txt');
    body.append(h('span', 'ms-txt', text));
    if (item && typeof item === 'object' && (item.assignee || item.limit)) {
      const b = h('span', 'ms-badges');
      if (item.assignee) b.append(h('span', 'ms-badge', '担当：' + item.assignee));
      if (item.limit) b.append(h('span', 'ms-badge', '期限：' + item.limit));
      body.append(b);
    }
    el.append(body);
    return el;
  }
  function build(data) {
    const nodes = [];
    if (Array.isArray(data.elements)) {
      data.elements.forEach(el => {
        if (!el || typeof el !== 'object') return;
        const raw = String(el.text ?? el.content ?? el.body ?? '');
        const text = raw.trim();
        if (!text) return;
        const hl = headingLevel(el);
        if (hl) { const n = h('div', 'ms-h ms-h' + hl, text); nodes.push(n); return; }
        if (String(el.type || '').toUpperCase() === 'TABLE' && Array.isArray(el.tableData)) {
          nodes.push(tableNode({ headers: null, rows: el.tableData })); return;
        }
        const lt = String(el.listType || el.list || el.bullet || el.glyphType || el.type || '').toUpperCase();
        const numbered = /^\d+[.．)、)]\s*/.test(text);
        const isList = lt.includes('BULLET') || lt.includes('NUMBER') || lt.includes('LIST') || /^[-*•‣◦●○◆◇・]/.test(text) || numbered;
        const depth = elementDepth(el, raw, isList);
        const level = numbered ? (depth ?? 0) : isList ? (depth ?? 0) + 1 : (depth ?? 0);
        const task = text.match(/^\[([ xX])\]\s*(.*)$/);
        if (task) nodes.push(lineNode(task[2], level, task[1].trim() ? 'done' : 'task'));
        else if (isList && !numbered) nodes.push(lineNode(text.replace(/^[-*•‣◦●○◆◇・]\s*/, ''), depth ?? 0, 'li'));   // ・◦▪▫ で階層を出す
        else nodes.push(lineNode(text, level, 'p'));
      });
      return nodes;
    }
    (Array.isArray(data.sections) ? data.sections : []).forEach(section => {
      const sec = [];
      if (section?.title) sec.push(h('div', 'ms-h ms-h1', section.title));
      const before = nodes.length;
      (Array.isArray(section?.blocks) ? section.blocks : []).forEach(block => {
        if (block?.title && block.title !== block?.subtitle) sec.push(h('div', 'ms-h ms-h3', block.title));
        if (block?.subtitle) sec.push(h('div', 'ms-h ms-h3', block.subtitle));
        const bt = tableData(block?.table ?? block?.rows);
        if (bt) sec.push(tableNode(bt));
        const taskBlock = isTaskBlock(section, block);
        flatten(block?.items).forEach(({ item, text, level }) => {
          if (String(text).trim()) sec.push(lineNode(text, level - 1, taskBlock ? 'task' : 'li', item));
        });
      });
      const st = tableData(section?.table ?? section?.rows);
      if (st) sec.push(tableNode(st));
      flatten(section?.tasks).forEach(({ item, text, level }) => sec.push(lineNode(text || '（内容なし）', level - 1, 'task', item)));
      if (sec.length) { if (before) sec[0].classList.add('ms-gap'); nodes.push(...sec); }
    });
    return nodes;
  }

  /* ---------- 画面 ---------- */
  const CSS = `
#morningSaver{--s:1;position:fixed;inset:0;z-index:50;display:flex;flex-direction:column;background:#10202c;color:#f3f6f8;
  font-family:"BIZ UDPGothic","Hiragino Sans",sans-serif;opacity:0;pointer-events:none;transition:opacity .6s ease;cursor:default;
  padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
#morningSaver.on{opacity:1;pointer-events:auto}
#morningSaver .ms-head{display:flex;align-items:baseline;gap:14px;padding:16px 26px 10px;border-bottom:1px solid rgba(255,255,255,.15);flex:none}
#morningSaver .ms-title{font-size:24px;font-weight:800;flex:none}
#morningSaver .ms-now{flex:0 1 auto;min-width:0;display:flex;align-items:baseline;gap:10px;padding:3px 16px;border-radius:10px;border:2px solid #4fa3d1;background:rgba(79,163,209,.16);white-space:nowrap;overflow:hidden}
#morningSaver .ms-now[hidden]{display:none}
#morningSaver .ms-now-main{font-size:22px;font-weight:800;flex:none}
#morningSaver .ms-now-left{font-size:17px;font-weight:700;color:#a9d4f0;flex:none;font-variant-numeric:tabular-nums}
#morningSaver .ms-now-next{font-size:15px;color:#c7d3dc;min-width:0;overflow:hidden;text-overflow:ellipsis}
#morningSaver .ms-now.is-check{border-color:#f4c842;background:#f4c842;color:#10202c}
#morningSaver .ms-now.is-check .ms-now-left,#morningSaver .ms-now.is-check .ms-now-next{color:#10202c}
#morningSaver .ms-date{font-size:16px;color:#a9bccb;margin-left:auto;flex:none}
#morningSaver .ms-clock{font-size:34px;font-weight:800;letter-spacing:1px;font-variant-numeric:tabular-nums}
#morningSaver .ms-bar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px 28px;padding:10px 26px;border-bottom:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.04)}
#morningSaver .ms-reqs{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;min-width:0}
#morningSaver .ms-ship{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;min-width:0}
#morningSaver .ms-ship-total{display:inline-flex;align-items:baseline;gap:6px;padding:4px 16px;border-radius:999px;border:2px solid #6fb98f;background:rgba(111,185,143,.14);font-size:17px;font-weight:800;color:#c9ecd7}
#morningSaver .ms-ship-total b{font-size:30px;font-weight:800;color:#fff;font-variant-numeric:tabular-nums}
#morningSaver .ms-ship-item{font-size:15px;color:#c7d3dc;white-space:nowrap}
#morningSaver .ms-ship-item b{font-size:18px;color:#f3f6f8;font-variant-numeric:tabular-nums;margin-left:3px}
#morningSaver .ms-reqs-label{font-size:16px;font-weight:800;color:#a9d4f0}
#morningSaver .ms-req{display:inline-flex;align-items:baseline;gap:6px;padding:4px 14px;border-radius:999px;border:2px solid rgba(255,255,255,.2);background:rgba(255,255,255,.06);font-size:17px}
#morningSaver .ms-req b{font-size:26px;font-weight:800;font-variant-numeric:tabular-nums}
#morningSaver .ms-req.is-pending{border-color:#f4c842;background:rgba(244,200,66,.14)}
#morningSaver .ms-req.is-pending b{color:#ffe08a}
#morningSaver .ms-req.is-clear{color:#b8d9c6}
#morningSaver .ms-req small{font-size:14px;color:#c7d3dc}
#morningSaver .ms-reqs-when{font-size:13px;color:#a9bccb}
#morningSaver .ms-main{flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:12px;padding:12px 26px;width:100%;box-sizing:border-box}
#morningSaver .ms-memo{--ms:1;flex:none;max-height:32%;overflow:hidden;border:2px solid #f4c842;border-radius:12px;background:rgba(244,200,66,.14);padding:8px 16px 10px;box-sizing:border-box;display:flex;flex-direction:column}
#morningSaver .ms-memo[hidden]{display:none}
#morningSaver .ms-memo-head{flex:none;display:flex;flex-wrap:wrap;align-items:baseline;gap:0 12px;font-size:17px;font-weight:800;color:#ffe08a}
#morningSaver .ms-memo-head small{font-size:14px;font-weight:400;color:#c7d3dc}
#morningSaver .ms-memo-text{min-height:0;column-gap:32px;overflow:hidden;font-size:calc(24px*var(--ms));font-weight:700;line-height:1.4;white-space:pre-wrap;overflow-wrap:anywhere}
#morningSaver .ms-body{flex:1;min-height:0;overflow:hidden;column-fill:auto;column-gap:36px;column-rule:1px solid rgba(255,255,255,.12)}
#morningSaver .ms-h{font-weight:800;margin:calc(10px*var(--s)) 0 calc(6px*var(--s));line-height:1.35;break-after:avoid;break-inside:avoid}
#morningSaver .ms-h:first-child{margin-top:0}
#morningSaver .ms-gap{margin-top:calc(18px*var(--s))}
#morningSaver .ms-h1{font-size:calc(25px*var(--s));padding-bottom:4px;border-bottom:3px solid #4fa3d1}
#morningSaver .ms-h2{font-size:calc(22px*var(--s));padding-bottom:3px;border-bottom:2px solid #4fa3d1}
#morningSaver .ms-h3{font-size:calc(19px*var(--s));padding-left:10px;border-left:5px solid #4fa3d1}
#morningSaver .ms-line{display:flex;align-items:baseline;gap:0 6px;font-size:calc(20px*var(--s));line-height:1.45;margin:calc(3px*var(--s)) 0;break-inside:avoid}
#morningSaver .ms-line[data-level="1"]{padding-left:calc(26px*var(--s))}
#morningSaver .ms-line[data-level="2"]{padding-left:calc(52px*var(--s))}
#morningSaver .ms-line[data-level="3"]{padding-left:calc(78px*var(--s))}
#morningSaver .ms-mark{flex:none;width:1em;text-align:center;color:#7fc3e8}
#morningSaver .ms-body-txt{min-width:0;flex:1}
#morningSaver .ms-line[data-level="2"],#morningSaver .ms-line[data-level="3"]{color:#d9e3ea}
#morningSaver .ms-task .ms-mark{color:#f4c842}
#morningSaver .ms-done{color:#8193a1}
#morningSaver .ms-done .ms-txt{text-decoration:line-through}
#morningSaver .ms-badges{display:inline-flex;flex-wrap:wrap;gap:4px;margin-left:8px;vertical-align:baseline}
#morningSaver .ms-badge{display:inline-block;font-size:calc(14px*var(--s));padding:0 10px;border-radius:999px;background:rgba(255,255,255,.12);color:#d5e1ea}
#morningSaver .ms-table{border-collapse:collapse;font-size:calc(17px*var(--s));margin:4px 0 8px;min-width:60%;max-width:100%;break-inside:avoid}
#morningSaver .ms-table th,#morningSaver .ms-table td{border:1px solid rgba(255,255,255,.25);padding:calc(4px*var(--s)) 10px;text-align:left;vertical-align:top}
#morningSaver .ms-table th{background:rgba(255,255,255,.08)}
#morningSaver .ms-duty{break-inside:avoid;max-width:calc(380px*var(--s));border:2px solid #6fb98f;border-radius:10px;background:rgba(111,185,143,.10);
  padding:calc(6px*var(--s)) 12px;margin:0 0 calc(10px*var(--s))}
#morningSaver .ms-duty-title{font-size:calc(15px*var(--s));font-weight:800;color:#9fdcb7;margin-bottom:2px}
#morningSaver .ms-duty-row{display:flex;flex-wrap:wrap;gap:0 8px;font-size:calc(16px*var(--s));line-height:1.45}
#morningSaver .ms-duty-label{color:#b8c8d4;flex:none}
#morningSaver .ms-duty-what{font-weight:700;min-width:0}
#morningSaver .ms-duty-row.is-on .ms-duty-what{color:#ffe08a}
#morningSaver .ms-more{font-size:calc(16px*var(--s));color:#f4c842;margin-top:6px}
#morningSaver .ms-empty{font-size:20px;color:#a9bccb}
#morningSaver .ms-notes{--ns:1;flex:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;max-height:48%;overflow:hidden}
#morningSaver .ms-notes.is-tall{max-height:65%}
#morningSaver .ms-notes-label{grid-column:1/-1;font-size:15px;font-weight:800;color:#ffb3a6;margin-bottom:-6px}
#morningSaver .ms-note{min-width:0;border:2px solid #e07b6a;border-radius:12px;background:rgba(224,123,106,.12);padding:calc(10px*var(--ns)) 14px}
#morningSaver .ms-note.is-old{border-color:rgba(224,123,106,.5);background:rgba(224,123,106,.06)}
#morningSaver .ms-note-title{font-size:calc(19px*var(--ns));font-weight:800;line-height:1.3;word-break:break-word}
#morningSaver .ms-note-meta{font-size:calc(13px*var(--ns));color:#c7d3dc;margin-top:2px}
#morningSaver .ms-note-text{font-size:calc(16px*var(--ns));line-height:1.4;margin-top:4px;white-space:pre-wrap;word-break:break-word}
#morningSaver .ms-foot{flex:none;padding:8px 26px 12px;font-size:15px;color:#a9bccb;text-align:center;border-top:1px solid rgba(255,255,255,.15)}
@media (max-width:1100px){
  #morningSaver .ms-head{flex-wrap:wrap}
  #morningSaver .ms-now{order:9;flex:1 1 100%}
}
@media (max-width:600px){
  #morningSaver .ms-now{flex-wrap:wrap;gap:0 10px;padding:3px 10px}
  #morningSaver .ms-now-main{font-size:17px;flex:0 1 auto;white-space:normal}
  #morningSaver .ms-now-left{font-size:15px}
  #morningSaver .ms-now-next{font-size:13px;flex:1 1 100%}
  #morningSaver .ms-head{padding:12px 16px 8px;flex-wrap:wrap}
  #morningSaver .ms-title{font-size:20px}
  #morningSaver .ms-clock{font-size:26px}
  #morningSaver .ms-main{padding:10px 16px}
  #morningSaver .ms-memo{padding:6px 12px 8px}
  #morningSaver .ms-memo-text{font-size:calc(19px*var(--ms))}
  #morningSaver .ms-bar{padding:8px 16px;gap:6px 14px}
  #morningSaver .ms-reqs{gap:6px 8px}
  #morningSaver .ms-ship-total{font-size:15px;padding:3px 12px}
  #morningSaver .ms-ship-total b{font-size:23px}
  #morningSaver .ms-req{font-size:15px;padding:3px 10px}
  #morningSaver .ms-req b{font-size:21px}
  #morningSaver .ms-foot{font-size:13px;padding:6px 16px 10px}
  #morningSaver .ms-notes{grid-template-columns:minmax(0,1fr);gap:6px}
  #morningSaver .ms-note{padding:calc(6px*var(--ns)) 10px}
}
@media (prefers-reduced-motion:reduce){#morningSaver{transition:none}}`;

  function mount() {
    if (S.root) return;
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.append(st);
    const root = h('div');
    root.id = 'morningSaver';
    root.setAttribute('aria-hidden', 'true');
    const head = h('div', 'ms-head');
    head.append(h('div', 'ms-title', '📢 今日の朝礼・共有事項'));
    S.nowEl = h('div', 'ms-now'); S.nowEl.hidden = true; head.append(S.nowEl);
    const date = h('div', 'ms-date'); head.append(date);
    S.clock = h('div', 'ms-clock'); head.append(S.clock);
    S.barEl = h('div', 'ms-bar');
    S.shipEl = h('div', 'ms-ship');
    S.reqEl = h('div', 'ms-reqs');
    S.barEl.append(S.shipEl, S.reqEl);
    const main = h('div', 'ms-main');
    S.body = h('div', 'ms-body');
    S.noteEl = h('div', 'ms-notes');
    S.memoEl = h('div', 'ms-memo'); S.memoEl.hidden = true;
    main.append(S.memoEl, S.body, S.noteEl);
    root.append(head, S.barEl, main, h('div', 'ms-foot', 'タップするか、バーコードを読むと梱包の画面に戻ります（タスクのチェックは出荷チェックリストで）'));
    root.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); hide(); });   // 下のボタンを押さないよう、消すだけにする
    S.root = root; S.dateEl = date;
    document.body.append(root);
    window.addEventListener('resize', () => { if (S.shown) fit(); });
  }

  /* 時間割の「今やること」と「次」（端末の時計で決める） */
  const toMin = t => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
  function fillNow() {
    const el = S.nowEl;
    if (!el) return;
    const { table, checks, days } = S.jikanSaved || S.jikan || { table: [], checks: [], days: [] };
    const [y, mo, d] = todayJST().split('-').map(Number);
    const now = toMin(hhmm());
    const i = days.includes(new Date(y, mo - 1, d).getDay())
      ? table.findIndex(([a, b]) => now >= toMin(a) && now < toMin(b)) : -1;
    const height = el.offsetHeight;
    el.hidden = i < 0;
    if (i >= 0) {
      const [, end, what] = table[i], next = table[i + 1];
      const check = checks.find(([t]) => now >= toMin(t) && now < toMin(t) + CHECK_MIN);
      el.classList.toggle('is-check', !!check);
      if (check) {
        el.replaceChildren(h('span', 'ms-now-main', '⚠ ' + check[1]), h('span', 'ms-now-next', '今の枠：' + what));
      } else {
        const soon = checks.find(([t]) => toMin(t) > now && toMin(t) <= toMin(end));
        el.replaceChildren(h('span', 'ms-now-main', '今：' + what), h('span', 'ms-now-left', '残り' + (toMin(end) - now) + '分'),
          h('span', 'ms-now-next', soon ? '次 ' + soon[0] + ' ' + soon[1] : next ? '次 ' + next[0] + ' ' + next[2] : ''));
      }
    } else el.replaceChildren();
    if (S.shown && el.offsetHeight !== height) fit();
  }

  /* 依頼くんの未対応件数（checklist.html の依頼バッジと同じ見せ方） */
  function fillReqs() {
    const el = S.reqEl;
    if (!el) return;
    const list = Array.isArray(S.reqs) ? S.reqs : null;
    el.hidden = !list || !list.length;
    fillBar();
    if (el.hidden) { el.replaceChildren(); return; }
    const at = S.reqsAt ? new Date(S.reqsAt) : null;
    const sameDay = !at || at.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }) === todayJST();
    const chips = list.map(r => {
      const pending = Number(r.pending) || 0, today = sameDay ? (Number(r.today) || 0) : 0;
      const chip = h('span', 'ms-req ' + (pending ? 'is-pending' : 'is-clear'));
      chip.append(h('span', '', r.label || ''));
      if (pending) {
        const b = h('b', '', pending); chip.append(document.createTextNode('未対応'), b, document.createTextNode('件'));
        if (today) chip.append(h('small', '', '（今日 ' + today + '件）'));
      } else {
        chip.append(h('span', '', today ? '✓ 完了（今日 ' + today + '件）' : '✓ 依頼なし'));
      }
      return chip;
    });
    const parts = [h('span', 'ms-reqs-label', '📮 依頼'), ...chips];
    if (at && Date.now() - at.getTime() > 60 * 60 * 1000) {
      parts.push(h('span', 'ms-reqs-when', at.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + '時点'));
    }
    el.replaceChildren(...parts);
  }

  /* 今日の出荷件数（出荷チェックリストの shukka_records/{日付}：手入力＋自動の合計） */
  function shipRows(rec) {
    if (!rec || typeof rec !== 'object') return [];
    const toN = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
    const meta = rec._meta || {};
    if (meta.counts && typeof meta.counts === 'object') {
      return Object.keys(meta.counts).map(id => ({ name: (meta.names && meta.names[id]) || '', n: toN(meta.counts[id]) }));
    }
    return Object.keys(rec).filter(k => !k.startsWith('_')).map(k => ({ name: k, n: toN(rec[k]) }));
  }
  function fillShip() {
    const el = S.shipEl;
    if (!el) return;
    const ok = S.shipDate === todayJST();
    const rows = ok ? shipRows(S.ship).filter(r => r.n > 0) : [];
    const total = rows.reduce((a, r) => a + r.n, 0);
    const tile = h('span', 'ms-ship-total');
    tile.append(document.createTextNode('📦 今日の出荷'), h('b', '', ok ? total.toLocaleString('ja-JP') : '—'), document.createTextNode('件'));
    el.replaceChildren(tile, ...rows.map(r => {
      const it = h('span', 'ms-ship-item', r.name || '（名前なし）');
      it.append(h('b', '', r.n.toLocaleString('ja-JP')));
      return it;
    }));
    el.hidden = !S.shipDate;   // 出荷件数を渡してこないページでは出さない
    fillBar();
  }
  function fillBar() {
    if (S.barEl) S.barEl.hidden = (!S.shipEl || S.shipEl.hidden) && (!S.reqEl || S.reqEl.hidden);
  }

  /* 休憩引き継ぎメモ（出荷チェックリストで書いたもの。今日の分だけ） */
  const memoText = () => S.memo && S.memoDate === todayJST() ? String(S.memo.text || '').trim() : '';
  function fillMemo() {
    const el = S.memoEl;
    if (!el) return;
    const text = memoText();
    el.hidden = !text;
    if (!text) { el.replaceChildren(); return; }
    const at = new Date(S.memo.at || NaN);
    const head = h('div', 'ms-memo-head', '☕ 休憩引き継ぎメモ');
    if (!isNaN(at)) head.append(h('small', '', '最終更新 ' + at.toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' })));
    head.append(h('small', 'ms-memo-more'));
    el.replaceChildren(head, h('div', 'ms-memo-text', text));
  }
  // 長いメモは列を増やし、次に文字を小さくして全文を出す。それでも入らないときは、続きがあることを知らせる
  function fitMemo() {
    const el = S.memoEl;
    if (el.hidden) return;
    const t = el.querySelector('.ms-memo-text'), more = el.querySelector('.ms-memo-more');
    more.textContent = '';
    const maxCols = window.matchMedia('(max-width:600px)').matches ? 1 : t.clientWidth >= 900 ? 3 : 2;
    const tries = [];
    for (let c = 1; c <= maxCols; c++) tries.push([c, 1]);
    for (const k of [0.9, 0.8, 0.7, 0.6]) tries.push([maxCols, k]);
    for (const [c, k] of tries) {
      t.style.columnCount = c > 1 ? String(c) : '';
      el.style.setProperty('--ms', String(k));
      if (t.scrollHeight <= t.clientHeight + 1 && t.scrollWidth <= t.clientWidth + 1) return;
    }
    more.textContent = '…続きは出荷チェックリストで';
  }

  /* 最新の共有ノート（3件、横に並べる） */
  function fillNote() {
    const list = S.notes, el = S.noteEl;
    el.hidden = !list.length;
    if (!list.length) { el.replaceChildren(); return; }
    const cards = list.map((n, i) => {
      const d = n.createdAtMs ? new Date(n.createdAtMs) : null;
      const when = d ? (d.getMonth() + 1) + '/' + d.getDate() : '';
      const card = h('div', 'ms-note' + (i ? ' is-old' : ''));
      card.append(h('div', 'ms-note-title', (n.pinned ? '📌 ' : '') + (n.title || '（無題）')),
        h('div', 'ms-note-meta', [n.category, when, n.author].filter(Boolean).join('・')));
      const text = String(n.content || '').replace(/\n{3,}/g, '\n\n').trim();
      if (text) card.append(h('div', 'ms-note-text', text));
      return card;
    });
    el.replaceChildren(h('div', 'ms-notes-label', '📓 共有ノート（新しい順）'), ...cards);
  }

  /* スクロールしないで1画面に収める */
  let items = [];
  /* 共有ノートは全文を出す：入りきらないときは文字を小さくする（それでも入らなければ枠を広げる） */
  function fitNotes() {
    const el = S.noteEl;
    el.classList.remove('is-tall');
    if (el.hidden) return;
    const over = () => el.scrollHeight > el.clientHeight + 1;
    const steps = [1, 0.9, 0.8, 0.7, 0.62, 0.55, 0.5];
    for (const tall of [false, true]) {
      el.classList.toggle('is-tall', tall);
      for (const k of steps) {
        el.style.setProperty('--ns', String(k));
        if (!over()) return;
      }
    }
    // ここまで来るのはとても長いノートのとき：一番小さい文字で、入る分だけ表示
  }

  function fit() {
    fitMemo();
    fitNotes();
    const root = S.root, body = S.body;
    const phone = window.matchMedia('(max-width:600px)').matches;
    const base = phone ? 0.85 : 1;
    const maxCols = phone ? 1 : (body.clientWidth >= 1600 ? 4 : body.clientWidth >= 900 ? 3 : 2);
    const over = () => body.scrollHeight > body.clientHeight + 1 || body.scrollWidth > body.clientWidth + 1;
    const setCols = n => { body.style.columnCount = String(n); };
    const duty = dutyNode();
    body.replaceChildren(...(duty ? [duty] : []), ...items);
    if (!items.length) { body.append(h('div', 'ms-empty', '今日の朝礼データはまだありません')); setCols(1); root.style.setProperty('--s', String(base)); return; }
    // ① 文字はそのままで列を増やす → ② 一番多い列数のまま文字を少し小さく
    const tries = [];
    for (let c = 1; c <= maxCols; c++) tries.push([c, 1]);
    for (const k of [0.9, 0.8, 0.72]) if (base * k >= 0.68) tries.push([maxCols, k]);   // 本文14px以上
    for (const [c, k] of tries) {
      setCols(c);
      root.style.setProperty('--s', String(base * k));
      if (!over()) return;
    }
    // ③ まだ入らない：後ろの行から「ほかN行」にまとめる
    const more = h('div', 'ms-more');
    let hidden = 0;
    const note = () => { more.textContent = '…ほか ' + hidden + ' 行（続きは出荷チェックリストの朝礼で）'; };
    body.append(more);
    const keep = duty ? 2 : 1;   // ごみの日の枠と「ほかN行」は残す
    while (body.children.length > keep && over()) { body.children[body.children.length - 2].remove(); hidden++; note(); }
    while (body.children.length > keep && body.children[body.children.length - 2].classList.contains('ms-h')) {
      body.children[body.children.length - 2].remove(); hidden++; note();
    }
  }

  function safeCanShow() {
    try { return !!S.canShow(); } catch (e) { return false; }
  }

  // now=true：開いた直後など、1分待たずに今すぐ出す（読み込み中に操作があったときはやめる）
  // manual=true：ボタンで出す。作業中でも、出すものが少なくても出す
  async function tryShow(now, manual) {
    if (S.shown) return;
    if (!manual && (document.hidden || !safeCanShow())) return arm();
    const t0 = lastHard;   // 開いた直後は、マウスを動かしただけなら出す（タップ・キー・スキャンがあったらやめる）
    const [data] = await Promise.all([load(false), loadGarbage()]);
    if (S.shown) return;
    if (!manual) {
      const idleOk = now ? lastHard === t0 : Date.now() - lastActivity >= S.idleMs - 50;
      if (document.hidden || !safeCanShow() || !idleOk) return arm();
    }
    const nodes = data ? build(data) : [];
    const hasReqs = Array.isArray(S.reqs) && S.reqs.length;
    const hasShip = S.shipDate === todayJST();
    if (!manual && !nodes.length && !S.notes.length && !hasReqs && !hasShip && !memoText()) return arm();   // 出すものが何もなければ出さない（ボタンのときは出す）
    mount();
    items = nodes;
    S.manual = !!manual;
    fillShip();
    fillReqs();
    fillMemo();
    fillNote();
    const [, m, d] = todayJST().split('-');
    S.dateEl.textContent = Number(m) + '月' + Number(d) + '日';
    S.clock.textContent = hhmm();
    fillNow();
    clearInterval(S.clockTimer);
    S.clockTimer = setInterval(() => { S.clock.textContent = hhmm(); fillNow(); if (S.shipDate && S.shipDate !== todayJST()) fillShip(); if (!S.memoEl.hidden && !memoText()) { fillMemo(); fit(); } if (!S.manual && !safeCanShow()) hide(); }, 5000);
    S.shown = true;
    S.root.classList.add('on');
    fit();
  }

  function hide() {
    if (!S.shown) return;
    S.shown = false;
    S.manual = false;
    clearInterval(S.clockTimer);
    S.root.classList.remove('on');
    arm();
  }

  let lastActivity = Date.now();
  let lastHard = 0;   // マウス移動以外の操作（タップ・キー・スキャンなど）をした時刻
  function arm() {
    clearTimeout(S.timer);
    const wait = Math.max(1000, S.idleMs - (Date.now() - lastActivity));
    S.timer = setTimeout(tryShow, wait);
  }
  function activity(e) {
    lastActivity = Date.now();
    if (e !== 'move') lastHard = lastActivity;
    if (S.shown && e === 'move') return;   // 表示中はマウスを動かしただけでは消さない（クリック・キー・スキャンで消す）
    if (S.shown) hide(); else arm();
  }

  function init(opts) {
    opts = opts || {};
    if (opts.idleMs > 0) S.idleMs = opts.idleMs;
    if (typeof opts.canShow === 'function') S.canShow = opts.canShow;
    // キー入力は止めずにそのまま通す（スキャナの1回目も元の入力欄に入る）
    ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input'].forEach(t =>
      document.addEventListener(t, activity, { capture: true, passive: true }));
    // マウスを動かしたら1分を数え直す（机の振動などの小さな動きは無視）。表示中は消さない
    document.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse') return;
      const p = S.lastMove; S.lastMove = { x: e.clientX, y: e.clientY };
      if (p && Math.abs(p.x - e.clientX) + Math.abs(p.y - e.clientY) > 12) activity('move');
    }, { passive: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); else activity(); });
    load(true);   // 開いたときに1回読んでおく
    loadGarbage();
    arm();
  }

  function setNotes(list) {
    S.notes = (Array.isArray(list) ? list : []).filter(n => n && typeof n === 'object').slice(0, 3);
    if (S.shown) { fillNote(); fit(); }
  }

  function setRequests(list, atMs) {
    S.reqs = (Array.isArray(list) ? list : []).filter(r => r && typeof r === 'object');
    S.reqsAt = Number(atMs) || Date.now();
    if (S.shown) { fillReqs(); fit(); }
  }

  function setShipments(date, record) {
    S.shipDate = String(date || '');
    S.ship = record && typeof record === 'object' ? record : null;
    if (S.shown) { fillShip(); fit(); }
  }

  function setMemo(date, memo) {
    const before = memoText();
    S.memoDate = String(date || '');
    S.memo = memo && typeof memo === 'object' ? memo : null;
    if (S.shown && memoText() !== before) { fillMemo(); fit(); }   // レ点など、メモ以外の変更では描き直さない
  }

  /* チェックリストで保存した時間割（settings/jikanwari の中身。なければ null） */
  function setTimetable(d) {
    const ok = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
    const table = (d && Array.isArray(d.rows) ? d.rows : []).filter(x => x && ok(x.start) && ok(x.end) && x.start < x.end && x.what).map(x => [x.start, x.end, String(x.what)]);
    S.jikanSaved = table.length ? {
      table,
      checks: (Array.isArray(d.checks) ? d.checks : []).filter(x => x && ok(x.time) && x.what).map(x => [x.time, String(x.what)]),
      days: (Array.isArray(d.days) ? d.days : [1, 2, 3, 4, 5]).map(Number)
    } : null;
    fillNow();
  }

  global.MorningSaver = {
    init, setNotes, setRequests, setShipments, setTimetable, setMemo,
    show: () => tryShow(true), open: () => tryShow(true, true), hide, reload: () => load(true)
  };
})(window);
