const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const s = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
const cut = (a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));
const { buildSales, saleAutoDocs, saleCheck } = new Function('console', `
  ${cut('function parseDate(', 'function shortDate')}
  ${cut('const SALE = {', 'function saleWhen')}
  ${cut('function saleCheck(', 'async function saleSave')}
  return { buildSales, saleAutoDocs, saleCheck };`)({ warn() {} });
const sale = o => ({ mall: 'shopee', region: 'SG', title: 'S', impactLevel: 'high', startDate: '2027-01-15', endDate: '2027-01-17', status: 'scheduled', ...o });
const at = (today, ...docs) => buildSales(docs, today);

test('高は14日前、中・低は7日前から出す', () => {
  assert.equal(at('2026-12-31', sale()).length, 0);
  assert.equal(at('2027-01-01', sale()).length, 1);
  for (const impactLevel of ['medium', 'low']) {
    assert.equal(at('2027-01-07', sale({ impactLevel })).length, 0);
    assert.equal(at('2027-01-08', sale({ impactLevel })).length, 1);
  }
});
test('警戒の終わり（なければ終了日）の翌日に消える', () => {
  assert.equal(at('2027-01-17', sale()).length, 1);
  assert.equal(at('2027-01-18', sale()).length, 0);
  assert.equal(at('2027-01-20', sale({ warehouseAlertEnd: '2027-01-20' })).length, 1);
  assert.equal(at('2027-01-21', sale({ warehouseAlertEnd: '2027-01-20' })).length, 0);
});
test('4日前は予告、3日前から準備、当日から警戒', () => {
  const p = d => at(d, sale())[0].phase;
  assert.deepEqual(['2027-01-11', '2027-01-12', '2027-01-14', '2027-01-15', '2027-01-17'].map(p), ['notice', 'ready', 'ready', 'alert', 'alert']);
  assert.equal(at('2027-01-13', sale({ warehouseAlertStart: '2027-01-13' }))[0].phase, 'alert');
});
test('国だけ違うセールは1枚にまとめ、開始日やモールが違えば分ける', () => {
  const r = at('2027-01-10', sale({ region: 'TH', notes: 'a' }), sale({ notes: 'a' }), sale({ region: 'TW', notes: 'b', impactLevel: 'low' }), sale({ mall: 'amazon' }), sale({ startDate: '2027-01-16' }));
  assert.equal(r.length, 3);
  const g = r.find(x => x.regions.length === 3);
  assert.deepEqual(g.regions, ['SG', 'TW', 'TH']);
  assert.equal(g.level, 'high');
  assert.deepEqual(g.notes, ['【SG/TH】a', '【TW】b']);
});
test('中止・終了・日付の間違いは出さず、近いもの→重要なものの順に並べる', () => {
  const r = at('2027-01-15', sale({ title: 'x', status: 'cancelled' }), sale({ title: 'y', status: 'ended' }), sale({ title: 'z', startDate: '1/15' }),
    sale({ title: '予告高', startDate: '2027-01-25', endDate: '2027-01-26' }), sale({ title: '警戒低', impactLevel: 'low' }), sale({ title: '警戒高' }), sale({ title: '準備中', impactLevel: 'medium', startDate: '2027-01-17' }));
  assert.deepEqual(r.map(x => x.title), ['警戒高', '警戒低', '準備中', '予告高']);
});

const auto = (today, cfg = {}, docs = []) => saleAutoDocs(today, cfg, docs);
const ids = l => l.map(x => x.autoId);
test('定例セールを年またぎでも作り、止めた種類・回は出さない', () => {
  const l = ids(auto('2026-12-28'));
  assert.ok(l.includes('shopee-zoro:2027-01-01') && l.includes('rakuten-5-0:2026-12-30') && l.includes('yahoo-5:2027-01-05'));
  assert.ok(!l.some(x => x.startsWith('shopee-payday')));
  assert.ok(ids(auto('2026-12-28', { rules: { 'shopee-payday': true } })).includes('shopee-payday:2026-12-25'));
  assert.ok(!ids(auto('2026-12-28', { rules: { 'yahoo-5': false } })).some(x => x.startsWith('yahoo')));
  assert.ok(!ids(auto('2026-12-28', { skip: ['yahoo-5:2027-01-05'] })).includes('yahoo-5:2027-01-05'));
});
test('小さい定例は前日から控えめな色で出し、ゾロ目は警戒を続ける', () => {
  const show = (d, cfg) => buildSales(auto(d, cfg), d).map(x => `${x.mall}:${x.title}:${x.phase}`);
  assert.ok(!show('2027-01-03').some(x => x.startsWith('yahoo')));
  assert.ok(show('2027-01-04').includes('yahoo:5のつく日:notice'));
  assert.ok(show('2027-01-05').includes('yahoo:5のつく日:notice'));
  assert.ok(show('2027-01-04').includes('shopee:1.1 セール:alert'));
  assert.ok(!show('2027-01-05').some(x => x.startsWith('shopee')));
  assert.ok(!show('2027-01-02', { after: 0 }).some(x => x.startsWith('shopee')));
});
test('同じ時期の登録があれば定例は出さない', () => {
  const y = sale({ mall: 'yahoo', startDate: '2027-01-04', endDate: '2027-01-06' });
  assert.ok(!ids(auto('2027-01-03', {}, [y])).includes('yahoo-5:2027-01-05'));
  assert.ok(ids(auto('2027-01-03', {}, [{ ...y, status: 'cancelled' }])).includes('yahoo-5:2027-01-05'));
});
test('登録の入力チェック', () => {
  const v = { mall: 'shopee', title: 'x', startDate: '2027-01-01', endDate: '2027-01-03' };
  assert.equal(saleCheck(v, ['SG']), '');
  assert.match(saleCheck(v, []), /国/);
  assert.match(saleCheck({ ...v, endDate: '2026-12-31' }, ['SG']), /終了日/);
  assert.match(saleCheck({ ...v, peakDate: '2027-01-04' }, ['SG']), /ピーク/);
  assert.match(saleCheck({ ...v, warehouseAlertEnd: '2026-12-30' }, ['SG']), /警戒/);
});
test('過ぎた日を見るときは、終了にしたセールもその日の時点で出す', () => {
  const d = sale({ status: 'ended' });
  assert.equal(buildSales([d], '2027-01-16', true).length, 1);
  assert.equal(buildSales([d], '2027-01-16').length, 0);
  assert.equal(buildSales([sale({ status: 'cancelled' })], '2027-01-16', true).length, 0);
});
