const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function loadIsSameMorningDate() {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const match = source.match(/function isSameMorningDate\(data, targetDate\) \{[\s\S]*?\n\}/);
  assert.ok(match);

  const context = vm.createContext({ window: {} });
  vm.runInContext(`${match[0]}\nwindow.isSameMorningDate = isSameMorningDate`, context);
  return context.window.isSameMorningDate;
}

test('morning data accepts 朝礼_YYYYMMDD filename format', () => {
  const isSameMorningDate = loadIsSameMorningDate();

  assert.equal(isSameMorningDate({ title: '朝礼_20261207' }, '2026-12-07'), true);
  assert.equal(isSameMorningDate({ id: '朝礼_20261207' }, '2026-12-07'), true);
  assert.equal(isSameMorningDate({ title: '朝礼_20261208' }, '2026-12-07'), false);
});

test('decision and action item blocks are recognized as tasks', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /決定事項/);
  assert.match(source, /アクション(?:アイテム)?/);
  assert.match(source, /morningTaskKey\(data, 'block'/);
  assert.match(source, /onchange: e => saveMorningTask\(key, e\.target\.checked\)/);
});
