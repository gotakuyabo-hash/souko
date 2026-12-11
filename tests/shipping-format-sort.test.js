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
  assert.match(html, /<button[^>]*id="sortStandard"[^>]*type="button"[^>]*>標準順（配送種別・棚番降順・受注日時）<\/button>/);
  assert.match(source, /getCompanyRank\(a\.shipType\)/);
  assert.match(source, /compareShelfLists\(a\.shelfKeys,\s*b\.shelfKeys\)/);
  assert.match(source, /a\.orderDateMs \?\? Infinity/);
  assert.match(source, /if \(!sa && sb\) return 1;/);
  assert.match(source, /return -sa\.localeCompare\(sb, 'ja', \{ numeric: true, sensitivity: 'base' \}\);/);
  assert.match(source, /function hasMultipleSkus\(rows\)/);
  assert.match(source, /if \(ma !== mb\) return ma - mb;/);
  assert.match(source, /g\.multiSku = hasMultipleSkus\(g\.rows\)/);
});

test('shipping format fixes shelf keys, QR compacting, and popup timing', () => {
  assert.match(source, /rows\.flatMap\(r => getShelfKeysForRow\(r, masterMap\)\)/);
  assert.match(source, /compactWithK && compactWithK\.length <= PACK_QR_MAX_LEN/);
  assert.match(source, /const printWin = window\.open\('', '_blank'\);[\s\S]*?if \(!await safeEnsureStockAllocation\(\)\)/);
  assert.match(source, /g\.rows\.flatMap\(r => getShelfKeysForRow\(r, masterMap\)\)/);
});

test('shipping format preserves button hints and normal SKU multipliers', () => {
  assert.match(source, /button\.dataset\.originalInnerHTML = button\.innerHTML/);
  assert.match(source, /ent\.qty \+= qty \* \(Number\(m\.multiplier\) \|\| 1\)/);
  assert.match(source, /row\[SG\.MGMT\] = orderNo/);
  assert.match(source, /if \(!masterItemsCache\.length\) loadMasterItems\(\)\.then\(\(\) => loadCwRequests\(\)\)/);
});
