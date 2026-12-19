/* =============================================================
   朝礼スクリーンセーバー（共通部品）morning-saver.js
   しばらく操作がないとき、今日の朝礼・共有事項（checklist.html と同じGASのデータ）を全画面で表示する。
   表示は読むだけ（タスクのレ点は checklist.html で付ける）。

   ・タップ／クリック／キー入力（バーコードスキャナ含む）／マウスを動かす → すぐ消える
   ・消すときに入力を止めないので、スキャンした1回目はそのまま元の画面の入力になる
   ・canShow() が false のあいだ（作業中など）は表示しない

   使い方
     <script src="morning-saver.js"></script>
     MorningSaver.init({ idleMs: 60000, canShow: () => true });
   ※ 朝礼データの読み方は checklist.html の renderMorning() と合わせている。
     checklist.html 側の読み方を変えたときは、こちらも合わせて直す。
   ============================================================= */
(function (global) {
  'use strict';

  const MORNING_GAS_URL = 'https://script.google.com/macros/s/AKfycbxOQvHX9uYfXwoF2g_aNwVxLwYn3yQTadHR-ZNkBtmtsnvnlv5QLVWkje_yjknCiHen3w/exec';
  const REFRESH_MS = 10 * 60 * 1000;   // 朝礼データを読み直す間隔（表示する直前に、これより古ければ読み直す）

  const S = {
    idleMs: 60000, canShow: () => true,
    date: '', data: null, loadedAt: 0, loading: null,
    timer: null, shown: false, root: null, body: null, clock: null, clockTimer: null,
    scrollRaf: 0, lastMove: null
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
  function lineNode(text, level, kind, item) {
    const el = h('div', 'ms-line ms-' + kind);
    el.dataset.level = String(Math.max(0, Math.min(level, 3)));
    el.append(h('span', 'ms-txt', text));
    if (item && typeof item === 'object' && (item.assignee || item.limit)) {
      const b = h('span', 'ms-badges');
      if (item.assignee) b.append(h('span', 'ms-badge', '担当：' + item.assignee));
      if (item.limit) b.append(h('span', 'ms-badge', '期限：' + item.limit));
      el.append(b);
    }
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
        else nodes.push(lineNode(text, level, isList ? 'li' : 'p'));
      });
      return nodes;
    }
    (Array.isArray(data.sections) ? data.sections : []).forEach(section => {
      const sec = [];
      if (section?.title) sec.push(h('div', 'ms-h ms-h1', section.title));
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
      if (sec.length) { const box = h('section', 'ms-sec'); box.append(...sec); nodes.push(box); }
    });
    return nodes;
  }

  /* ---------- 画面 ---------- */
  const CSS = `
#morningSaver{position:fixed;inset:0;z-index:50;display:flex;flex-direction:column;background:#10202c;color:#f3f6f8;
  font-family:"BIZ UDPGothic","Hiragino Sans",sans-serif;opacity:0;pointer-events:none;transition:opacity .6s ease;cursor:default;
  padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
#morningSaver.on{opacity:1;pointer-events:auto}
#morningSaver .ms-head{display:flex;align-items:baseline;gap:14px;padding:18px 26px 12px;border-bottom:1px solid rgba(255,255,255,.15)}
#morningSaver .ms-title{font-size:24px;font-weight:800;flex:1}
#morningSaver .ms-date{font-size:16px;color:#a9bccb}
#morningSaver .ms-clock{font-size:34px;font-weight:800;letter-spacing:1px;font-variant-numeric:tabular-nums}
#morningSaver .ms-scroll{flex:1;overflow:hidden;position:relative}
#morningSaver .ms-body{padding:18px 26px 40px;max-width:1100px;margin:0 auto;will-change:transform}
#morningSaver .ms-sec{margin:0 0 22px}
#morningSaver .ms-h{font-weight:800;margin:18px 0 8px;line-height:1.4}
#morningSaver .ms-h1{font-size:26px;padding-bottom:6px;border-bottom:3px solid #4fa3d1}
#morningSaver .ms-h2{font-size:23px;padding-bottom:4px;border-bottom:2px solid #4fa3d1}
#morningSaver .ms-h3{font-size:20px;padding-left:10px;border-left:5px solid #4fa3d1}
#morningSaver .ms-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;font-size:21px;line-height:1.6;margin:5px 0}
#morningSaver .ms-line[data-level="1"]{padding-left:28px}
#morningSaver .ms-line[data-level="2"]{padding-left:56px}
#morningSaver .ms-line[data-level="3"]{padding-left:84px}
#morningSaver .ms-li .ms-txt::before{content:"・"}
#morningSaver .ms-task .ms-txt::before{content:"▶ ";color:#f4c842}
#morningSaver .ms-done{color:#8193a1;text-decoration:line-through}
#morningSaver .ms-done .ms-txt::before{content:"✓ "}
#morningSaver .ms-badge{display:inline-block;font-size:14px;padding:1px 10px;border-radius:999px;background:rgba(255,255,255,.12);color:#d5e1ea}
#morningSaver .ms-table{border-collapse:collapse;font-size:18px;margin:8px 0 14px;min-width:60%}
#morningSaver .ms-table th,#morningSaver .ms-table td{border:1px solid rgba(255,255,255,.25);padding:6px 10px;text-align:left;vertical-align:top}
#morningSaver .ms-table th{background:rgba(255,255,255,.08)}
#morningSaver .ms-foot{padding:10px 26px 14px;font-size:15px;color:#a9bccb;text-align:center;border-top:1px solid rgba(255,255,255,.15)}
@media (max-width:600px){
  #morningSaver .ms-head{padding:14px 16px 10px;flex-wrap:wrap}
  #morningSaver .ms-title{font-size:20px}
  #morningSaver .ms-clock{font-size:26px}
  #morningSaver .ms-body{padding:14px 16px 30px}
  #morningSaver .ms-line{font-size:17px}
  #morningSaver .ms-h1{font-size:21px} #morningSaver .ms-h2{font-size:19px} #morningSaver .ms-h3{font-size:17px}
  #morningSaver .ms-table{font-size:15px}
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
    const date = h('div', 'ms-date'); head.append(date);
    S.clock = h('div', 'ms-clock'); head.append(S.clock);
    const scroll = h('div', 'ms-scroll');
    S.body = h('div', 'ms-body'); scroll.append(S.body);
    root.append(head, scroll, h('div', 'ms-foot', 'タップするか、バーコードを読むと梱包の画面に戻ります（タスクのチェックは出荷チェックリストで）'));
    root.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); hide(); });   // 下のボタンを押さないよう、消すだけにする
    S.root = root; S.dateEl = date;
    document.body.append(root);
  }

  function startScroll() {
    cancelAnimationFrame(S.scrollRaf);
    const box = S.body, wrap = box.parentNode;
    box.style.transform = 'translateY(0)';
    const PAUSE = 4000, SPEED = 22;   // 上下で4秒止まり、毎秒22pxで流す
    let y = 0, dir = 1, wait = performance.now() + PAUSE, last = performance.now();
    const step = now => {
      if (!S.shown) return;
      const max = box.scrollHeight - wrap.clientHeight;
      const dt = Math.min(100, now - last); last = now;
      if (max > 4 && now >= wait) {
        y += dir * SPEED * dt / 1000;
        if (y >= max) { y = max; dir = -1; wait = now + PAUSE; }
        else if (y <= 0) { y = 0; dir = 1; wait = now + PAUSE; }
        box.style.transform = 'translateY(' + (-y) + 'px)';
      } else if (max <= 4 && y) { y = 0; box.style.transform = 'translateY(0)'; }
      S.scrollRaf = requestAnimationFrame(step);
    };
    S.scrollRaf = requestAnimationFrame(step);
  }

  function safeCanShow() {
    try { return !!S.canShow(); } catch (e) { return false; }
  }

  async function tryShow() {
    if (S.shown || document.hidden || !safeCanShow()) return arm();
    const data = await load(false);
    if (!data || S.shown || document.hidden || !safeCanShow() || Date.now() - lastActivity < S.idleMs - 50) return arm();
    const nodes = build(data);
    if (!nodes.length) return arm();
    mount();
    S.body.replaceChildren(...nodes);
    const [, m, d] = todayJST().split('-');
    S.dateEl.textContent = Number(m) + '月' + Number(d) + '日';
    S.clock.textContent = hhmm();
    clearInterval(S.clockTimer);
    S.clockTimer = setInterval(() => { S.clock.textContent = hhmm(); if (!safeCanShow()) hide(); }, 5000);
    S.shown = true;
    S.root.classList.add('on');
    startScroll();
  }

  function hide() {
    if (!S.shown) return;
    S.shown = false;
    cancelAnimationFrame(S.scrollRaf);
    clearInterval(S.clockTimer);
    S.root.classList.remove('on');
    arm();
  }

  let lastActivity = Date.now();
  function arm() {
    clearTimeout(S.timer);
    const wait = Math.max(1000, S.idleMs - (Date.now() - lastActivity));
    S.timer = setTimeout(tryShow, wait);
  }
  function activity() {
    lastActivity = Date.now();
    if (S.shown) hide(); else arm();
  }

  function init(opts) {
    opts = opts || {};
    if (opts.idleMs > 0) S.idleMs = opts.idleMs;
    if (typeof opts.canShow === 'function') S.canShow = opts.canShow;
    // キー入力は止めずにそのまま通す（スキャナの1回目も元の入力欄に入る）
    ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input'].forEach(t =>
      document.addEventListener(t, activity, { capture: true, passive: true }));
    // マウスを少し動かしたときも戻す（机の振動などの小さな動きは無視）
    document.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse') return;
      const p = S.lastMove; S.lastMove = { x: e.clientX, y: e.clientY };
      if (p && Math.abs(p.x - e.clientX) + Math.abs(p.y - e.clientY) > 12) activity();
    }, { passive: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); else activity(); });
    load(true);   // 開いたときに1回読んでおく
    arm();
  }

  global.MorningSaver = { init, show: () => { lastActivity = 0; tryShow(); }, hide, reload: () => load(true) };
})(window);
