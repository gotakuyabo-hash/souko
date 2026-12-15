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

test('storage withdrawal prints inspection sheet immediately from the withdrawal plan', () => {
  assert.match(source, /await applyOut\(plan, \{ date, reqId: r\.id \}\);[\s\S]*?printHkPack\(r, plan\);/);
  assert.match(source, /const printRows = plan[\s\S]*?plan\.map\(p => \(\{ lot: S\.lots\.get\(p\.id\), qty: p\.qty \}\)/);
});

test('JAN product lookup retries network failures and uses a plain text JSON request', () => {
  assert.match(source, /async function findProduct[\s\S]*?for \(const endpoint of endpoints\)/);
  assert.match(source, /headers: \{ 'Content-Type': 'text\/plain;charset=UTF-8' \}/);
  assert.match(source, /signal: controller\.signal/);
  assert.match(source, /new AbortController\(\)/);
});

test('seller sheet creation requires an email and reports GAS HTTP failures', () => {
  assert.match(source, /const save = async \(requireMail = false\)/);
  assert.match(source, /if \(requireMail && !mails\.length\)/);
  assert.match(source, /headers: \{ 'Content-Type': 'text\/plain;charset=UTF-8' \}/);
  assert.match(source, /cache: 'no-store'/);
  assert.match(source, /if \(!res\.ok\)/);
  assert.match(source, /new AbortController\(\)/);
  assert.match(source, /const r = await callExport\(\{ seller \}\)/);
  assert.match(source, /AKfycby4qkkn5M5RWNyc5wUmKTwzhSuxaZy1cdC4guM-HvOukLBZhypasiXzLfp2x0RQo1iX\/exec/);
});
