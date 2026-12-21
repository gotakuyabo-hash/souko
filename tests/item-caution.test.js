const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/item-caution.js'), 'utf8'), context);
const check = s => context.ItemCaution.check(s);

const REAL = 'Derila Ergo冷却ピローケース、低反発枕冷却カバー、暑い眠りの方のための通気性デザイン、冷却効果Derila 21.2 x 14.2 x 4.7インチの枕に最適カバーのみ。';

test('No.20144の実際の商品名は「中身：カバーのみ」を大きく出す（警告で止めない）', () => {
  const c = check(REAL);
  assert.equal(c.level, 'info');
  assert.equal(c.label, '中身：カバーのみ');
  assert.equal(check('Pillow cover only').label, '中身：カバーのみ');
  assert.equal(check('枕カバー付きセット 本体のみ').label, '中身：本体のみ');
});

test('「のみ・only」がなく、カバーと枕・本体・セットの両方がある商品名は要確認', () => {
  for (const s of ['Derila Ergo冷却ピローケース、低反発枕冷却カバー', 'スマホ本体＋カバー', '枕カバー2枚セット', 'Pillow Cover for memory foam'])
    assert.equal(check(s).level, 'warn', s);
});

test('片方の言葉しかない商品名は何も出さない', () => {
  for (const s of ['低反発枕', 'スマホカバー', 'Reset cover', 'カバーのみ', '', undefined])
    assert.equal(check(s), null, String(s));
});
