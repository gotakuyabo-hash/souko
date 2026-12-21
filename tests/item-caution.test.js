const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/item-caution.js'), 'utf8'), context);
const check = s => context.ItemCaution.check(s);

const REAL = 'Derila Ergo冷却ピローケース、低反発枕冷却カバー、暑い眠りの方のための通気性デザイン、冷却効果Derila 21.2 x 14.2 x 4.7インチの枕に最適カバーのみ。';

test('No.20144の実際の商品名は「中身：カバーのみ」を出し、梱包前に確認する', () => {
  const c = check(REAL);
  assert.equal(c.level, 'info');
  assert.equal(c.confirm, true);
  assert.equal(c.label, '中身：カバーのみ');
  assert.equal(check('Pillow cover only').label, '中身：カバーのみ');
  assert.equal(check('枕カバー付きセット 本体のみ').label, '中身：本体のみ');
});

test('「のみ・only」がなく、カバーと枕・本体・セットの両方がある商品名は要確認', () => {
  for (const s of ['Derila Ergo冷却ピローケース、低反発枕冷却カバー', 'スマホ本体＋カバー', 'Laura Ashley - クイーンキルトセット 枕カバー付き、コットン、リバーシブル', 'Pillow Cover for memory foam']) {
    const c = check(s);
    assert.equal(c.level, 'warn', s);
    assert.equal(c.confirm, true, s);
  }
});

test('工具のみ・ツールのみ・単品は中身を表示するだけ（確認画面なし）', () => {
  const cases = {
    'DEWALT XTREMETM 12V MAX ブラシレス 5-3/8インチ 円鋸 (工具のみ) (DCS512B)': '中身：工具のみ',
    'Dewalt DCS356BR 20V MAX XR マルチツール(ツールのみ)(リニューアル)': '中身：ツールのみ',
    'Blendtec ブレンテック WildSide+ジャー単品 ワイルドサイドプラス【ジャー単品】': '中身：ジャー単品'
  };
  for (const [s, label] of Object.entries(cases)) {
    const c = check(s);
    assert.equal(c.label, label, s);
    assert.equal(c.confirm, false, s);
  }
});

test('関係ない商品名には何も出さない', () => {
  for (const s of ['低反発枕', 'スマホカバー', 'Reset cover', 'カバーのみ', '', undefined,
    'Blox Fruits - ガスフルーツ収納ケースバンドル - シリーズ3 - ぬいぐるみ',
    'Travelpro Tourlite ソフトサイド 2点セット 軽量スーツケース 21インチ',
    'Samsung Galaxy Tab S10 FE | 128GB, Wi-Fiのみ',
    'ドッキングステーション PD3.0、Windowsのみ。'])
    assert.equal(check(s), null, String(s));
});
