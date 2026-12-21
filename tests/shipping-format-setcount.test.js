const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../public/shipping-format.html'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '../public/shipping-format.js'), 'utf8');

function loadHelpers() {
  const a = source.indexOf('function setCountFromText');
  const b = source.indexOf('function setCountIssueLines');
  const ctx = {};
  new Function('ctx', source.slice(a, b) + '\nctx.setCountFromText = setCountFromText; ctx.findSetCountIssues = findSetCountIssues; ctx.masterSetCountMismatch = masterSetCountMismatch;')(ctx);
  return ctx;
}

test('reads set counts from product names and SKUs', () => {
  const { setCountFromText } = loadHelpers();
  assert.equal(setCountFromText('SHINSE　植物性プロテイン300g　2個セット　4595123109182'), 2);
  assert.equal(setCountFromText('4595123109182plant2pcs'), 2);
  assert.equal(setCountFromText('３本組'), 3);
  assert.equal(setCountFromText('お試し3種セット'), 0);
  assert.equal(setCountFromText('マスク50枚入り'), 0);
  assert.equal(setCountFromText('1セット'), 0);
});

test('flags a 2-pack registered with multiplier 1 (SHINSE #1167)', () => {
  const { findSetCountIssues, masterSetCountMismatch } = loadHelpers();
  const groups = [{ skus: [{ skuCode: '4595123109182plant2pcs', csvName: 'SHINSE 植物性プロテイン300g 2個セット', productName: 'SHINSE 植物性プロテイン', status: 'REGISTERED', multiplier: 1, orderQty: 2 }] }];
  const issues = findSetCountIssues(groups);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].expected, 2);
  assert.equal(issues[0].actual, 1);
  groups[0].skus[0].multiplier = 2;
  assert.equal(findSetCountIssues(groups).length, 0);
  groups[0].skus[0].multiplier = 1; groups[0].skus[0].setCountOk = 2;
  assert.equal(findSetCountIssues(groups).length, 0);
  assert.deepEqual(masterSetCountMismatch({ skuCode: 'x2pcs', productName: 'A', multiplier: 1 }), { expected: 2, actual: 1 });
  assert.equal(masterSetCountMismatch({ skuCode: 'S', productName: '2個セット', isSet: true, components: [{ qty: 1 }, { qty: 1 }] }), null);
});

test('warns before zaico and offers a master filter', () => {
  assert.match(source, /const scIssues = findSetCountIssues\(pickGroups\);/);
  assert.match(html, /filterSetCountMismatch\(\)/);
});
