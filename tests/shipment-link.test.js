const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function loadWindowScript(file) {
  const context = vm.createContext({ window: {}, console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', file), 'utf8'), context);
  return context.window;
}

test('issued Yamato CSV can be parsed by headers', () => {
  const window = loadWindowScript('issued-csv.js');
  const result = window.IssuedCsv.fromRows([
    ['伝票番号', '送り状種類', 'お客様管理番号', '出荷予定日', 'お届け先名称1', '品名2'],
    ['123456789012', '0', 'ABC-12345', '2026/12/04', '山田 太郎 様', '(No.10266)']
  ], 'yamato.csv');

  assert.equal(result.error, undefined);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].tracking, '123456789012');
  assert.equal(result.rows[0].orderNo, 'ABC-12345');
  assert.equal(result.rows[0].date, '2026-12-04');
});

test('shipment No. extraction accepts No. text with or without parentheses', () => {
  const window = loadWindowScript('ship-keys.js');

  assert.deepEqual(
    Array.from(window.ShipKeys.nosFromTexts(['(No.10266,10267)', 'No.10300'])),
    [10266, 10267, 10300]
  );
});
