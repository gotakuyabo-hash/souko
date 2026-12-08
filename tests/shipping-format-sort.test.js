const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../public/shipping-format.html'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '../public/shipping-format.js'), 'utf8');

test('shipping format exposes an explicit received-date sort', () => {
  assert.match(html, /id="sortOrderDate"/);
  assert.match(html, /sortOrderRowsByDate/);
  assert.match(source, /window\.sortOrderRowsByDate\s*=\s*\(\)\s*=>/);
  assert.match(source, /orderSortState\.col === 'orderDate'/);
});

test('shipping format standard sort uses delivery, shelf, and received-date priorities', () => {
  assert.match(html, /標準順（配送種別・棚番・受注日時）/);
  assert.match(source, /getCompanyRank\(a\.shipType\)/);
  assert.match(source, /compareShelfLists\(a\.shelfKeys,\s*b\.shelfKeys\)/);
  assert.match(source, /a\.orderDateMs \?\? Infinity/);
});
