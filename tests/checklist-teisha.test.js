const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('checklist does not require Google login', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /const REQUIRE_LOGIN = false;/);
  assert.doesNotMatch(source, /出庫にはログインが必要です/);
});

test('stock out API accepts an optional login token', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const lzRun = source.match(/async function lzRun\(user, sheetId, fn, args\) \{[\s\S]*?\n\}/);
  assert.ok(lzRun);
  assert.match(lzRun[0], /let idToken = '';/);
  assert.match(lzRun[0], /if \(user\) idToken = await user\.getIdToken\(\);/);
  assert.match(lzRun[0], /JSON\.stringify\(\{ idToken, sheetId, fn, args \}\)/);
});

test('stock out can be undone and records the created sheet rows', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /↩ 出庫を戻す/);
  assert.match(source, /async function teishaUndo\(orderNo\)/);
  assert.match(source, /'deleteManualOut'/);
  assert.match(source, /rows: createdRows/);
});

test('定者さんの依頼に在庫シートの棚番を表示する', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /function teishaShelfOf\(r\)/);
  assert.match(source, /r\.shelfNumber \|\| r\.shelf_number \|\| r\.shelf \|\| r\.location \|\| r\.place/);
  assert.match(source, /teishaShelfBadge\(l\.code\)/);
  assert.match(source, /棚番 \$\{shelf\}/);
});
