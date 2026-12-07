const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('staff seller groups are collapsed by default', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/notes.html'), 'utf8');

  assert.match(source, /const expandedSellers = new Set\(\);/);
  assert.match(source, /const collapsed = !expandedSellers\.has\(g\.key\);/);
  assert.match(source, /expandedSellers\.add\(key\)/);
});

test('seller choices only include sellers with items in the current staff tab', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/notes.html'), 'utf8');

  assert.match(source, /const base = staffTab === 'active' \? activeStaff : historyStaff;\s*base\.forEach\(s =>/);
});
