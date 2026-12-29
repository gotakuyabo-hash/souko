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

test('legacy Yamato CSV uses AG for the order number', () => {
  const window = loadWindowScript('issued-csv.js');
  const row = Array(33).fill('');
  row[0] = 'A-COLUMN-VALUE';
  row[1] = '0';
  row[3] = '123456789012';
  row[4] = '20261204';
  row[32] = 'No:ABC-12345';

  const result = window.IssuedCsv.fromRows([row], 'yamato.csv');

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].orderNo, 'No:ABC-12345');
});

test('Sagawa issued CSV uses item 2 fixed 16-digit number as the link key', () => {
  const window = loadWindowScript('issued-csv.js');
  const result = window.IssuedCsv.fromRows([
    ['お問い合わせ送り状No.', '出荷日', 'お客様管理番号', '品名２', '品名３'],
    ['123456789012', '2026/12/18', 'ROBOT-IN-ID', '固定番号 9791242617809983', '429831-20261125-0149721997']
  ], 'sagawa.csv');

  assert.equal(result.error, undefined);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].carrier, 'sagawa');
  assert.equal(result.rows[0].tracking, '123456789012');
  assert.equal(result.rows[0].fixedNo, '9791242617809983');
  assert.equal(result.rows[0].managementNo, 'ROBOT-IN-ID');
  assert.equal(result.rows[0].orderNo, '429831-20261125-0149721997');
});

test('Sagawa issued CSV falls back to management number when item 3 is blank', () => {
  const window = loadWindowScript('issued-csv.js');
  const result = window.IssuedCsv.fromRows([
    ['お問い合わせ送り状No.', '出荷日', 'お客様管理番号', '品名２', '品名３'],
    ['444010771035', '2026/12/18', '6b24b451b6a5cb90', '8411299141812305', '']
  ], 'sagawa.csv');

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].fixedNo, '8411299141812305');
  assert.equal(result.rows[0].managementNo, '6b24b451b6a5cb90');
  assert.equal(result.rows[0].orderNo, '6b24b451b6a5cb90');
});

test('Sagawa issued CSV with "No:order" in item 2 links by the computed key', () => {
  const context = vm.createContext({ window: {}, console });
  ['ship-keys.js', 'issued-csv.js'].forEach(f => vm.runInContext('var ShipKeys = window.ShipKeys;' + fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'), context));
  const { ShipKeys, IssuedCsv } = context.window;
  const head = ['お問い合わせ送り状No.', '出荷日', 'お客様管理番号', '品名２', '品名３'];
  const read = (item2, item3) => IssuedCsv.fromRows([head, ['123456789012', '2026/12/29', 'ROBOT-ID', item2, item3]], 'sagawa.csv').rows[0];
  ['#1163', '1234567890123456', '249-6619400-1539038', '429831-20261125-0149721997'].forEach(no => {
    const r = read('No:' + no, '');
    assert.equal(r.orderNo, no);
    assert.equal(ShipKeys.resolveSagawaOrder([r], no).length, 1);
  });
  // 以前の送り状・USくんの送り状（品名2が16桁）もそのまま紐づく
  const no = '429831-20261125-0149721997';
  const old = read(ShipKeys.sagawaManagementNo(no), no);
  assert.equal(old.orderNo, no);
  assert.equal(ShipKeys.resolveSagawaOrder([old], no).length, 1);
});

test('restoring packed items fills every quantity back to complete', () => {
  const window = loadWindowScript('pack-qr.js');
  const items = [
    { qty: 2, scanned: 0, manual: 1 },
    { qty: 1, scanned: 1, manual: 0 }
  ];

  assert.equal(window.PackQr.restorePackedItems(items), true);
  assert.deepEqual(items, [
    { qty: 2, scanned: 2, manual: 0 },
    { qty: 1, scanned: 1, manual: 0 }
  ]);
  assert.equal(window.PackQr.restorePackedItems(items), false);
});

test('resetting a packing sheet also removes the shared done record', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/pack.html'), 'utf8');
  assert.match(source, /\$\(\'resetBtn\'\)\.onclick\s*=\s*async\s*\(\)\s*=>/);
  assert.match(source, /\{ done: \{ \[k\]: deleteField\(\) \} \}/);
  assert.match(source, /state\.doneWritten\s*=\s*''/);
  assert.match(source, /delete PROG\.done\[k\]/);
});

test('packing completion requires every item and markPacked has a guard', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/pack.html'), 'utf8');
  assert.match(source, /function allItemsPacked\(\) \{\s*return !state\.us && state\.items\.length > 0 && state\.items\.every\(x => x\.scanned === x\.qty\);\s*\}/);
  assert.match(source, /function maybeCompletePack\(\) \{\s*if \(!allItemsPacked\(\)\) return;/);
  assert.match(source, /function markPacked\(\)\{\s*if \(state\.us \|\| !state\.order \|\| state\.canceled \|\| holdOf\(\) \|\| !authUser \|\| !allItemsPacked\(\)\) return;/);
});

test('Shopee labels accept TWN OrderID and SPX tracking numbers', () => {
  const window = loadWindowScript('pack-qr.js');

  assert.equal(window.PackQr.isShopeeOrder('261130MPCMG96F'), true);
  assert.equal(window.PackQr.isShopeeTracking('SPXTH123456789012'), true);
  assert.equal(window.PackQr.normalizeShopeeLabel('SPXTH123456789012 / 261130MPCMG96F'), 'SPXTH123456789012');
  assert.equal(window.PackQr.normalizeShopeeLabel('261130MPCMG96F'), '261130MPCMG96F');

  assert.equal(
    window.PackQr.shopeeLabelMatch('261130MPCMG96F', '', '261130MPCMG96F').ok,
    true
  );
  assert.equal(
    window.PackQr.shopeeLabelMatch('261130MPCMG96F', 'SPXTH123456789012', 'SPXTH123456789012').ok,
    true
  );
  assert.equal(
    window.PackQr.shopeeLabelMatch('261130MPCMG96F', 'SPXTH123456789012', 'SPXTH999999999999').shape,
    true
  );
});
