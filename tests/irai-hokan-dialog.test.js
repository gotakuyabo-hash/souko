const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/irai.js'), 'utf8');

test('Shopee hokan out detection includes shipment and return keywords without storage text', () => {
  assert.match(source, /\/出荷\|発送\|出庫\|返品\|Amazon\\s\*返品\|アマゾン\\s\*返品\/i\.test\(r\.type \|\| ''\)/);
});

test('needsHokanDialog accepts shipment and return keywords for Shopee hokan requests', () => {
  const fallback = source.match(/if \(isShopeeHokan\(r\) && \(([^;]+)\)\) return true;/);
  assert.ok(fallback);
  assert.match(fallback[1], /出荷\|発送\|出庫\|返品/);
});
