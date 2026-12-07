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
  assert.match(source, /r\.shelfNumber \|\| r\.shelf_number \|\| r\.shelfNo \|\| r\.shelf_no \|\| r\.shelf/);
  assert.match(source, /teishaShelfBadge\(l\.code\)/);
  assert.match(source, /棚番 \$\{shelf\}/);
});

test('棚番をキャッシュだけでなく最新の在庫データから再取得する', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /lzRun\(user, seller\.sheetId, 'getData', \[\]\)/);
  assert.match(source, /const loadFresh = async/);
});

test('商品選択モーダルに重複する出庫数欄を作らない', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const picker = source.match(/function pickTeishaProducts\(ng, data\) \{[\s\S]*?\n\}/);
  assert.ok(picker);
  assert.doesNotMatch(picker[0], /type: 'number'/);
  assert.match(picker[0], /上の依頼欄で設定/);
  assert.match(source, /teishaQtyIn|TEISHA\.qty/);
});

test('JANを優先し型番を別商品として抽出しない', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const match = source.match(/function teishaLines\(x\) \{[\s\S]*?\n\}\nfunction teishaQtyIn/);
  assert.ok(match);
  assert.match(match[0], /const janRe/);
  assert.match(match[0], /\\d\{8,14\}/);
  assert.match(match[0], /型番/);
  assert.match(match[0], /hits\.length === 1/);
});

test('棚番号列名と在庫行のF列を棚番として認識する', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /\/棚番号\|棚番\/\.test\(normalized\)/);
  assert.match(source, /Array\.isArray\(r\).*r\[5\]/);
});

test('URL内のgidをJANとして誤抽出しない', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /const codeText = text\.replace/);
  assert.match(source, /janRe\.exec\(codeText\)/);
});

test('棚番号を列名のゆれ・JAN・商品名のどれでも照合する', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /r\.barcode \|\| r\.jan \|\| r\.ean/);
  assert.match(source, /r\.productName \|\| r\.product_name/);
  assert.match(source, /\/棚番号\|棚番\/\.test\(normalized\)/);
});

test('指定商品のJANと棚番号LZ-1を照合できる', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const start = source.indexOf('const teishaCodeKey');
  const end = source.indexOf('function teishaShelfFind(code)', start);
  assert.ok(start >= 0 && end > start);
  const part = source.slice(start, end);
  const vm = require('node:vm');
  const context = vm.createContext({
    Array, Object, String, Map,
    normCode: v => String(v == null ? '' : v).replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\s/g, '')
  });
  vm.runInContext(part, context);
  const data = { stock: [{ code: '4991551047193', name: 'フォード ウォーターマトリックス CV-T トリートメント', '棚番号': 'LZ-1' }] };
  const shelfMap = context.teishaShelfMap(data);
  assert.equal(shelfMap.get('4991551047193'), 'LZ-1');
});
