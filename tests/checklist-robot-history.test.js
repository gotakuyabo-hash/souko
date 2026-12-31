const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
const a = src.indexOf('/* rh-pure-start'), b = src.indexOf('/* rh-pure-end */');
assert.ok(a >= 0 && b > a);
const ctx = vm.createContext({});
vm.runInContext(`const RH_COL = { SHOP: 3, ORDER: 5 };${src.slice(a, b)}; this.api = { rhNorm, rhIsShopee, rhParse, rhShopMap, rhJudge };`, ctx);
const { rhNorm, rhIsShopee, rhParse, rhShopMap, rhJudge } = ctx.api;

const PASTE = `ステータス\t 一部失敗  失敗  成功
17件 が該当しました。
店舗\t処理種別\t処理状況\t終了時間\t処理結果
 テストA店\tステータス変更\t処理済み\t2026/12/24 17:06\t移動ステータス：Shipped
受注番号\tステータス\tメッセージ
250-0000001-0000001\t成功\tWarning(ship-methodの項目が無効です。)
100001-20261224-0000000001
成功
Success.
B-77\t失敗\tError
B-78\t一部失敗\tError
B-77\t成功\tSuccess.
#1163\t成功\tSuccess.`;

test('貼り付けた履歴から受注番号と結果を読む（改行区切り・やり直しも）', () => {
  const m = rhParse(PASTE);
  assert.equal(m.size, 5);
  assert.equal(m.get('25000000010000001').ok, true);
  assert.equal(m.get('100001202612240000000001').ok, true);
  assert.equal(m.get('B77').ok, true);
  assert.equal(m.get('B78').status, '一部失敗');
  assert.equal(m.get('#1163').ok, true);
});

const row = (shop, no) => { const r = Array(10).fill(''); r[3] = shop; r[5] = no; return r; };
test('分割された受注CSVをつなぎ、そろわないものは使わない', () => {
  const j = JSON.stringify({ rows: [row('A店', '1-1'), row('B店', '2-2')] });
  const base = { date: 'd', name: 'n', savedAt: 1, parts: 2 };
  const p0 = { ...base, part: 0, data: j.slice(0, 20) }, p1 = { ...base, part: 1, data: j.slice(20) };
  assert.equal(rhShopMap([p1, p0]).get('11'), 'A店');
  assert.equal(rhShopMap([p0]).size, 0);
});

const shops = new Map([['A1', 'A店'], ['A2', 'A店'], ['B1', 'B店']]);
const ok = { ok: true, status: '成功' }, ng = { ok: false, status: '失敗' };
test('全ショップに成功があればOK（件数の一部不足は許す）', () => {
  const r = rhJudge(new Set(['A1', 'A2', 'B1']), shops, new Map([['A1', ok], ['B1', ok]]));
  assert.equal(r.pass, true);
  assert.equal(r.rows.find(x => x.shop === 'A店').packed, 2);
});
test('履歴に出てこないショップ・失敗のあるショップはOKにしない', () => {
  const miss = rhJudge(new Set(['A1', 'B1']), shops, new Map([['A1', ok]]));
  assert.equal(miss.pass, false);
  assert.equal(miss.rows[0].shop + miss.rows[0].state, 'B店missing');
  assert.equal(rhJudge(new Set(['A1', 'A2']), shops, new Map([['A1', ok], ['A2', ng]])).pass, false);
});
test('ショップ不明・Shopee・梱包0件の扱い', () => {
  assert.equal(rhIsShopee(rhNorm('261130MPCMG96F')), true);
  assert.equal(rhIsShopee('26113012345678'), false);
  const h = new Map([['A1', ok], ['X1', ok]]);
  assert.equal(rhJudge(new Set(['A1', 'X1', '261130MPCMG96F']), shops, h).pass, true);
  assert.equal(rhJudge(new Set(['A1', 'X2']), shops, h).pass, false);
  assert.equal(rhJudge(new Set(), shops, h).pass, false);
});

/* ---------- サーバー側（functions/robot-history.js） ---------- */
const RH = require('../functions/robot-history.js');
test('判定の処理は、チェックリストとサーバーで同じ内容', () => {
  const pure = s => s.match(/\/\* rh-pure-start[^\n]*\n([\s\S]*?)\n\/\* rh-pure-end \*\//)[1];
  assert.equal(pure(src), pure(fs.readFileSync(path.join(__dirname, '../functions/robot-history.js'), 'utf8')));
});

const ACC = { name: 'テスト', url: 'https://ri99.robot-in.com/paas/admin/', user: 'u&1', pass: 'p"<2' };
// Robot-inに似せた画面。opts で失敗のしかたを変える
function fake(opts = {}) {
  const log = [];
  const res = (body, h = {}, status = 200) => new Response(status === 302 ? null : body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...h } });
  const inner = rows => `移動ステータス：処理済<table><tr><th>受注番号</th><th>ステータス</th><th>メッセージ</th></tr>${rows.map(([n, s]) => `<tr><td><a href="/x">${n}</a></td><td>${s}</td><td>Success.</td></tr>`).join('')}</table>`;
  const page = (d, rows, next = '') => `<a href="logout.html">ログアウト</a><form method="post" action="hist.html"><input type="hidden" name="mode" value="search"><input type="text" name="from" value="${d}"><input name="to" value='${d}'><select name="shop"><option value="">選択して下さい</option><option value="1">A</option></select><input type="checkbox" name="st[]" value="1" checked><input type="checkbox" name="st[]" value="2" checked="checked"><input type="checkbox" name="zz" value="9"></form><p>17件 が該当しました。</p><table><tr><td>A店</td><td>${inner(rows)}</td></tr></table>${next}`;
  const f = async (url, o) => {
    const u = new URL(url); log.push([o.method, u.pathname + u.search, o.body || '', o.headers.Cookie]);
    if (u.pathname === '/paas/admin/') return res('<!-- <form><input type=password name=old></form> --><form action="login.html" method="POST"><input type="hidden" name="token" value="t&amp;1"><input name="uid" placeholder="ユーザーID"><input type="password" name="pw"><input type="submit" value="Submit"></form>', { 'set-cookie': 'sid=abc; path=/' });
    if (u.pathname === '/paas/admin/login.html') {
      if (opts.away) return res('', { location: 'https://evil.example/' }, 302);
      if (opts.code) return res('認証コードを入力してください');
      return o.body === new URLSearchParams({ token: 't&1', uid: ACC.user, pw: ACC.pass }).toString() && !opts.badPass
        ? res('', { location: 'top.html', 'set-cookie': 'auth=ok' }, 302) : res('<form><input name=uid><input type=password name=pw></form>ログアウト');
    }
    if (u.pathname === '/paas/admin/top.html') return res('<a href="javascript:;">受注反映履歴</a><ul><li><a href="hist.html"><span>受注反映履歴</span></a></li></ul><a href="logout.html">ログアウト</a>');
    if (u.pathname === '/paas/admin/hist.html') {
      if (u.searchParams.get('p') === '2') return res(page('2026/12/24', [['B-2', '成功'], ['A-3', '失敗']]));
      const p = new URLSearchParams(o.body || '');
      return res(page(opts.ignoreDate ? '2026/12/01' : p.get('from') || '2026/12/31', [['250-1-1', '成功'], ['A-3', '成功']], '<a href="hist.html?p=2">次へ</a>'));
    }
    return res('', {}, 404);
  };
  return { f, log };
}
test('ログイン → メニュー → 日付で検索 → 次のページまで読む', async () => {
  const { f, log } = fake();
  const m = await RH.fetchHistory(ACC, '2026-12-24', f);
  assert.deepEqual([...m.keys()].sort(), ['25011', 'A3', 'B2']);
  assert.equal(m.get('A3').ok, true);
  const s = log.find(x => x[0] === 'POST' && x[1].endsWith('hist.html'));
  assert.equal(decodeURIComponent(s[2]), 'mode=search&from=2026/12/24&to=2026/12/24&shop=&st[]=1&st[]=2');
  assert.equal(s[3], 'sid=abc; auth=ok');
});
test('失敗したときは、理由を出して止まる', async () => {
  const run = (o, a = ACC) => RH.fetchHistory(a, '2026-12-24', fake(o).f);
  await assert.rejects(run({ badPass: true }), e => e.auth && /ログインできません/.test(e.message));
  await assert.rejects(run({ code: true }), e => e.auth && /2段階認証/.test(e.message));
  await assert.rejects(run({ ignoreDate: true }), /別の日/);
  await assert.rejects(run({ away: true }), /Robot-in以外/);
  await assert.rejects(run({}, { ...ACC, url: 'https://ri99.robot-in.com.evil.example/' }), /URLが正しくありません/);
});
