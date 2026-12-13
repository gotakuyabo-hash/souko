const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/shopeesheet.html'), 'utf8');

test('shopeesheet stock totals convert order quantities to numbers', () => {
  assert.match(source, /if \(o\.shipped\) x\.out \+= Number\(o\.qty\) \|\| 0; else x\.resv \+= Number\(o\.qty\) \|\| 0;/);
});

test('shopeesheet stock totals convert manual quantities to numbers', () => {
  assert.match(source, /get\(m\.code, m\.name\)\.man \+= Number\(m\.qty\) \|\| 0;/);
});
